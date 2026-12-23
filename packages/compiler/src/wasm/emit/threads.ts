// The threads tier's emission shapes: the shared-memory import entry and
// the shared-region reservation — the module-assembly pieces a
// `[build].features = ["threads"]` build adds, split out of module.ts so
// the assembler keeps the split's size ceiling. Everything here is
// byte-shape law: the off build never touches any of it.

import { ByteWriter } from "../encoder.js";
import { SHARED_REGION_BYTES, THREADS_DEFAULT_MAX_PAGES } from "./layout.js";

/**
 * The import section's entries, in order: the fixed WASI/oom function
 * imports, the user externs, and — a threads build only — the shared
 * linear memory (module `rho`, field `memory`), which occupies memory
 * index 0 exactly like the defined memory every other build carries in
 * its memory section. Function entries carry their interned type index;
 * the memory entry carries its shared limits (initial pages, maximum —
 * the threads proposal REQUIRES the maximum, and the importing host
 * reads these two numbers back to create the one
 * `WebAssembly.Memory({ initial, maximum, shared: true })` every
 * instance shares).
 */
export type WasmImport =
  | { module: string; name: string; typeIndex: number }
  | { module: string; name: string; memImport: { initial: number; maximum?: number } }
  | { module: string; name: string; globalImport: { valueType: number; mutable: boolean } };

/**
 * The shared linear memory's import entry: module `rho`, field `memory`
 * (the host namespace the oom hook already uses), kind 0x02, shared
 * limits with the required maximum. The memory section is omitted
 * entirely — the module carries NO defined memory — and the "memory"
 * export exports the imported one (memory index 0), so every consumer
 * that reads exports.memory keeps working, and two instances
 * instantiated against the same host-created Memory object see one
 * shared buffer (a defined memory would give each instantiation its OWN
 * buffer, which is precisely the sharing the feature must refuse). The
 * entry joins the import list LAST: the imported functions all sit at
 * the front, so the imported-FUNCTION count the defined functions'
 * absolute indices build on (`fidx`) reads the array before this lands,
 * and a memory import consumes no function-namespace index.
 */
export function threadsMemoryImport(initialPages: number, maximum: number): WasmImport {
  return { module: "rho", name: "memory", memImport: { initial: initialPages, maximum } };
}

/** One import entry's bytes: function shape (kind 0 + type index), the memory's (kind 0x02 + limits), or a global's (kind 0x03 + value type + mutability). */
export function writeWasmImport(payload: ByteWriter, imp: WasmImport): void {
  payload.name(imp.module).name(imp.name);
  if ("memImport" in imp) {
    if (imp.memImport.maximum !== undefined) {
      // Memory import with a maximum: limits flags 0x03 (has maximum, shared), min, max.
      payload.byte(0x02).byte(0x03).u32(imp.memImport.initial).u32(imp.memImport.maximum);
    } else {
      // Minimum only: the dynamic shape's shared-memory import — the
      // provider's memory declares no maximum, and an import naming one
      // would refuse it.
      payload.byte(0x02).byte(0x00).u32(imp.memImport.initial);
    }
  } else if ("globalImport" in imp) {
    // Global import: kind 0x03, the value type byte, the mutability flag.
    payload.byte(0x03).byte(imp.globalImport.valueType).byte(imp.globalImport.mutable ? 1 : 0);
  } else {
    payload.byte(0x00).u32(imp.typeIndex);
  }
}

/**
 * The threads build's shared region: reserved below the heap start,
 * 8-aligned, zero-initialized like every static region (see
 * SHARED_REGION_BYTES for the law). Answers the base address; the caller
 * moves `heapStart` up by the region's size —
 * `EmitOptions.sharedRegionBytes` when the build spells one, the default
 * constant otherwise.
 */
export function reserveSharedRegion(heapStart: number): number {
  return (heapStart + 7) & -8;
}

/**
 * The shared memory's effective maximum: a shared memory REQUIRES a
 * declared maximum (the threads proposal's validation rule — the hosts
 * that create the memory need the number), so a threads build without an
 * explicit one gets the documented default (THREADS_DEFAULT_MAX_PAGES or
 * the initial size, whichever is larger). An explicit max-pages raises
 * it; fixed mode pins it as always.
 */
export function threadsMaxPages(maxPages: number | undefined, initialPages: number): number {
  return maxPages ?? Math.max(initialPages, THREADS_DEFAULT_MAX_PAGES);
}

/** The shared region's byte size, re-exported for the assembler's heap arithmetic. */
export { SHARED_REGION_BYTES as sharedRegionBytes };
