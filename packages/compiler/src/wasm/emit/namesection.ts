// The standard `name` custom section's profiler subset: the module name
// (when the caller gave one) and every function's name, imports included,
// so a profile stack reads `rho_fmt_i32` instead of `wasm-function[42]`.
// Subsections: id byte, u32 size, contents. The release artifact law for
// the dynamic library shape strips the section (`EmitOptions.names` default
// true; `--names` keeps it on a `--lib` build) — the caller decides, this
// builder only writes the bytes.

import { ByteWriter } from "../encoder.js";
import { WasmImport } from "./threads.js";

/** Input of `buildNameSection` — the assembled build's names. */
export interface NameSectionInput {
  /** The module name subsection, when the build was given one. */
  moduleName?: string;
  /** The module's imports, in import order (functions first, indices 0..). */
  imports: WasmImport[];
  /** The imported-FUNCTION count: only the imports below it own a function index. */
  importedFuncs: number;
  /** The name -> absolute function index map, fully populated. */
  funcIndices: Map<string, number>;
}

/**
 * The `name` custom section's bytes (the section header included), ready
 * for one `out.section(SectionId.Custom, bytes)`.
 */
export function buildNameSection(input: NameSectionInput): Uint8Array {
  const namePayload = new ByteWriter();
  if (input.moduleName !== undefined) {
    const sub = new ByteWriter();
    sub.name(input.moduleName);
    namePayload.byte(0x00).u32(sub.bytes.length).raw(sub.bytes);
  }
  // Imports first (indices 0..importedFuncs-1, named as imported — the
  // compiler's WASI/oom shims and the reachable externs' field names), then
  // every defined function sorted by index. The map's entries below
  // importedFuncs are the externs themselves; their names came from the
  // import list already. Only FUNCTION imports take the names (the memory
  // and global imports of the threads/dynamic shapes sit past the
  // imported-function count and own no function index).
  const names: { index: number; name: string }[] = input.imports
    .slice(0, input.importedFuncs)
    .map((imp, i) => ({
      index: i,
      name: imp.name,
    }));
  for (const [name, index] of input.funcIndices) {
    if (index < input.importedFuncs) continue;
    names.push({ index, name });
  }
  names.sort((a, b) => a.index - b.index);
  const sub = new ByteWriter();
  sub.u32(names.length);
  for (const entry of names) {
    sub.u32(entry.index).name(entry.name);
  }
  namePayload.byte(0x01).u32(sub.bytes.length).raw(sub.bytes);
  const section = new ByteWriter();
  section.name("name").raw(namePayload.bytes);
  return section.bytes;
}
