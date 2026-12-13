/**
 * A tiny reader for a WebAssembly module's section headers: enough of the
 * binary format to say how big a compiled module is and where its bytes go —
 * type, import, func, memory, export, code, data, and the custom sections
 * (`name`, rho's `rho_abi`, ...). This is the playground's first size
 * readout; per-function attribution is a later, deeper pass.
 *
 * Zero dependencies, browser-friendly, and it never throws: a module without
 * the wasm header, with a truncated or otherwise malformed section table,
 * comes back as `undefined` — the same contract `readRhoAbi` gives the ABI.
 * Section ids this reader does not know are stepped over (the format is
 * forward-extensible); the summary still accounts for their bytes.
 */

/** One section of a module's binary, as its header describes it. */
export interface WasmSection {
  /** The section id: 0 custom, 1 type, 2 import, 3 func, 4 table, 5 memory,
   * 6 global, 7 export, 8 start, 9 element, 10 code, 11 data, 12 data count. */
  id: number;
  /** The custom section's name (id 0 only). */
  name?: string;
  /** The payload's size in bytes, not counting the header. */
  size: number;
  /** The payload's offset in the module bytes. */
  offset: number;
  /** Where the section's header starts (the id byte), so the header's own
   * bytes can be counted toward a size breakdown. */
  headerOffset: number;
}

/** A module's whole section table, as the binary lays it out. */
export interface WasmSections {
  /** The module's total byte length. */
  byteLength: number;
  /** Every section, in file order. */
  sections: WasmSection[];
}

/** Display names of the known section ids, indexed by id. */
export const SECTION_NAMES: readonly string[] = [
  "custom",
  "type",
  "import",
  "func",
  "table",
  "memory",
  "global",
  "export",
  "start",
  "elem",
  "code",
  "data",
  "datacount",
];

/** The wasm binary header: the 8 bytes every module starts with. */
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

/**
 * Walk the section headers of a compiled module. Returns `undefined` when
 * the bytes are not a wasm module or the table is malformed (a body that
 * overruns the file, a size that would rewind the cursor); a well-formed
 * table over any content comes back whole.
 */
export function readWasmSections(wasm: Uint8Array): WasmSections | undefined {
  if (wasm.length < HEADER.length) return undefined;
  for (let i = 0; i < HEADER.length; i++) {
    if (wasm[i] !== HEADER[i]) return undefined;
  }
  const sections: WasmSection[] = [];
  let p = HEADER.length;
  const readU32 = (): number | undefined => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (p >= wasm.length) return undefined;
      const byte = wasm[p++]!;
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) return result;
    }
  };
  while (p < wasm.length) {
    const headerOffset = p;
    const id = wasm[p++]!;
    const size = readU32();
    if (size === undefined) return undefined;
    const offset = p;
    const bodyEnd = offset + size;
    // A body must sit inside the module, and a corrupt size must not send
    // the cursor backwards (that would loop forever).
    if (bodyEnd > wasm.length || bodyEnd < offset) return undefined;
    if (id === 0) {
      const nameLength = readU32();
      if (nameLength === undefined || p + nameLength > bodyEnd) return undefined;
      // A custom section's name decodes as UTF-8; a broken one reads lossily.
      // The decoder is built here, not at module scope, so importing this
      // module stays side-effect-free and tree-shaking keeps whole module
      // out of bundles that do not read sections.
      const name = new TextDecoder().decode(wasm.subarray(p, p + nameLength));
      sections.push({
        id,
        name,
        size,
        offset,
        headerOffset,
      });
    } else {
      sections.push({ id, size, offset, headerOffset });
    }
    p = bodyEnd;
  }
  return { byteLength: wasm.length, sections };
}

/** One line of a size breakdown: a group of sections and their total bytes. */
export interface SectionSummaryRow {
  /** The display label: `code`, `memory`, or `custom "rho_abi"` for customs. */
  label: string;
  /** The group's total bytes, section headers included. */
  bytes: number;
  /** How many sections the group stands for. */
  count: number;
}

/**
 * Group a module's sections for display: the binary header as its own small
 * row, then the known ids in id order (each normally once, but repeats are
 * summed), then the custom sections in first-appearance order, each named.
 * Every byte of the module lands in exactly one row, so the rows add up to
 * the module's whole size.
 */
export function summarizeWasmSections(module: WasmSections | undefined): SectionSummaryRow[] {
  if (module === undefined) return [];
  const header: SectionSummaryRow = { label: "header", bytes: HEADER.length, count: 1 };
  const byId = new Map<number, SectionSummaryRow>();
  const customs = new Map<string, SectionSummaryRow>();
  for (const section of module.sections) {
    let row: SectionSummaryRow | undefined;
    if (section.id === 0) {
      const label = section.name !== undefined && section.name !== "" ? `custom "${section.name}"` : "custom";
      row = customs.get(label);
      if (row === undefined) {
        row = { label, bytes: 0, count: 0 };
        customs.set(label, row);
      }
    } else {
      row = byId.get(section.id);
      if (row === undefined) {
        row = { label: SECTION_NAMES[section.id] ?? `section ${section.id}`, bytes: 0, count: 0 };
        byId.set(section.id, row);
      }
    }
    row.bytes += section.offset + section.size - section.headerOffset;
    row.count += 1;
  }
  const known = [...byId.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
  return [header, ...known, ...customs.values()];
}
