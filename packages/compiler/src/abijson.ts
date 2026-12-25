/**
 * `<name>.abi.json` — the per-module instance of spec/abi.md's chapters 1,
 * 3 and 5, generated from the module's own `rho_abi` section plus the build's
 * dynamic-layout facts (the artifact set's fourth file). Chapter 1 is the
 * identity block: the ABI name and format version, the compiler version, the
 * core version pair, the link mode, the wasm feature tiers, the capability
 * set, the WASI subset and the extern namespaces the module's import section
 * names. Chapter 3 is the memory law the loader instantiates against: for a
 * dynamic module, where its static data sits in the shared linear memory and
 * where the shared bump heap begins (the number the loader patches the core
 * instance's `g_heap_ptr` to). Chapter 5 is the boundary: every export's
 * signature in rho's own terms (the section's export table, verbatim) and
 * the exported types' shape records. A static artifact carries the same
 * identity and boundary blocks; its memory block is absent (the static law
 * needs no relocation facts).
 *
 * Zero Node-only dependencies for browser compatibility. The file is data,
 * not a loader: a consumer reads it to know what a module needs and what it
 * offers before touching the wasm.
 */

import { readRhoAbi } from "./abi.js";

/** The wasm import section's name decoder: import module and field names
 * are UTF-8 (the wasm spec's own rule, and the writer's TextEncoder),
 * never byte-per-char latin1. */
const NAME_UTF8 = new TextDecoder("utf-8");

/** The dynamic-layout facts a `rho build --lib` build reports for its module. */
export interface AbiJsonDynamic {
  /**
   * Where the module's static data (its string-literal pool) sits in the
   * SHARED linear memory: DYNAMIC_POOL_BASE, the reserve law of spec/abi.md
   * chapter 6. The core instance's own static data stays below it.
   */
  staticDataBase: number;
  /**
   * The byte address the shared bump heap begins at for this module: the
   * module's own heap-start layout fact (its static data's end,
   * 16-aligned). The loader patches the core instance's `g_heap_ptr`
   * global to this number before the first call.
   */
  heapStart: number;
}

/** Options of `generateAbiJson` — all optional. */
export interface AbiJsonOptions {
  /** The module's name (the package or file-stem name the build shipped). */
  moduleName?: string;
  /**
   * The dynamic-layout facts (`rho build --lib`'s build report carries
   * them). Absent for a static artifact, which reads no memory block.
   */
  dynamic?: AbiJsonDynamic;
}

/**
 * Generate the `abi.json` text for a compiled module, or undefined when the
 * module carries no readable `rho_abi` section (nothing to describe — the
 * caller prints its own note, the way the declaration generator does).
 */
export function generateAbiJson(wasm: Uint8Array, opts?: AbiJsonOptions): string | undefined {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) return undefined;
  // The import surface, split the way chapter 6's table spells it: the
  // extern namespaces (the declared host functions — the section's import
  // table, which never records the compiler's plumbing), and the WASI subset
  // (the fields the import section names under wasi_snapshot_preview1). A
  // dynamic module additionally lists what its `rho.core` key carries —
  // the exact field set the loader wires and validates.
  const externs: { module: string; field: string }[] = abi.imports.map((imp) => ({ module: imp.module, field: imp.name }));
  const wasiFields = new Set<string>();
  const coreFields: string[] = [];
  let memoryFromCore = false;
  // Walk the wasm import section for the full truth (the section's import
  // table only records the externs; the WASI/core/memory plumbing is the
  // runtime's, so the module's own bytes are the authority for those).
  let p = 8;
  const readByte = (): number => wasm[p++]!;
  const readU32 = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = readByte();
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) return result;
    }
  };
  const readName = (): string => {
    const len = readU32();
    const text = NAME_UTF8.decode(wasm.subarray(p, p + len));
    p += len;
    return text;
  };
  let importPairs: { module: string; name: string; kind: number }[] | undefined;
  try {
    while (p < wasm.length) {
      const id = readByte();
      const size = readU32();
      const end = p + size;
      if (end > wasm.length) break;
      if (id === 2) {
        importPairs = [];
        const count = readU32();
        for (let i = 0; i < count; i++) {
          const module = readName();
          const name = readName();
          const kind = readByte();
          if (kind === 0) readU32(); // func: type index
          else if (kind === 2) {
            // memory: limits flags + min (+ max)
            const flags = readByte();
            readU32();
            if ((flags & 0x01) !== 0) readU32();
          } else if (kind === 3) {
            readByte();
            readByte(); // global: value type, mutability
          } else if (kind === 1) {
            // table: element type, limits flags, min (+ max)
            readByte();
            const flags = readByte();
            readU32();
            if ((flags & 0x01) !== 0) readU32();
          } else if (kind === 4) {
            readByte(); // tag: attribute
          }
          importPairs.push({ module, name, kind });
        }
        break;
      }
      p = end;
    }
  } catch {
    importPairs = undefined;
  }
  for (const imp of importPairs ?? []) {
    if (imp.module === "wasi_snapshot_preview1") wasiFields.add(imp.name);
    else if (imp.module === "rho.core") {
      if (imp.kind === 2) memoryFromCore = true;
      else coreFields.push(imp.name);
    }
    // Every other module name is an extern namespace the section table
    // already recorded; nothing to do here.
  }
  const dynamic = opts?.dynamic;
  const json: Record<string, unknown> = {
    // Chapter 1: identity.
    abi: {
      name: "rho-abi-1",
      formatVersion: `${abi.abiVersion.major}.${abi.abiVersion.minor}`,
      buildId: abi.buildId,
      compilerVersion: abi.compilerVersion,
    },
    ...(opts?.moduleName !== undefined ? { module: opts.moduleName } : {}),
    link: dynamic !== undefined ? "dynamic" : "static",
    core: {
      // The core major.minor pair the module's runtime was built against
      // (the prologue's trailing u16s): the loader requires an
      // offered core whose major equals this one and whose minor meets it.
      major: abi.coreVersion.major,
      minor: abi.coreVersion.minor,
      // The import key the dynamic shape loads against; a static module
      // embeds the surface and names no key.
      ...(dynamic !== undefined ? { importKey: "rho.core" } : {}),
    },
    features: abi.features,
    capabilities: abi.capabilities,
    wasi: Array.from(wasiFields),
    externs,
    ...(dynamic !== undefined
      ? {
          coreImports: {
            // Chapter 6's key contents, as the module imports them: the
            // runtime helpers (registry names), the runtime globals, and the
            // shared memory — exactly the field set the generated loader
            // wires and validates against the provided core instance.
            functions: coreFields.filter((f) => !f.startsWith("g_") && f !== "memory"),
            globals: coreFields.filter((f) => f.startsWith("g_")),
            memory: memoryFromCore,
          },
        }
      : {}),
    // Chapter 3: the memory law the loader instantiates against (the
    // dynamic shape's relocation facts; a static module needs none).
    ...(dynamic !== undefined
      ? {
          memory: {
            staticDataBase: dynamic.staticDataBase,
            heapStart: dynamic.heapStart,
          },
        }
      : {}),
    // Chapter 5: the boundary — every export's signature in rho's own terms
    // and the exported types' shape records, straight from the section.
    exports: abi.exports.map((exp) => ({
      name: exp.name,
      kind: exp.kind,
      params: exp.params,
      paramNames: exp.paramNames,
      ...(exp.paramDefaults !== undefined ? { paramDefaults: exp.paramDefaults } : {}),
      ...(exp.result !== undefined ? { result: exp.result } : {}),
    })),
    types: abi.types,
    // The handle faces (ABI 1.5): one row per handle-exported struct, the
    // method table beside it — the class's members with their signature
    // rows. Absent when the module carries no handle face.
    ...(abi.handles.length > 0
      ? {
          handles: abi.handles.map(({ typeName, methods }) => ({
            typeName,
            methods: methods.map((m) => ({
              name: m.name,
              params: m.params,
              paramNames: m.paramNames,
              ...(m.result !== undefined ? { result: m.result } : {}),
            })),
          })),
        }
      : {}),
  };
  return JSON.stringify(json, null, 2) + "\n";
}

/** Re-exported for the CLI's dynamic build: the reader the generator reads. */
export { readRhoAbi };
