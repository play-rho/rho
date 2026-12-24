// The dynamic-core shape's shared law: the `rho.core` import key, the
// memory-layout constants a dynamic module and the core instance it loads
// against agree on, the classification of which fixed runtime helpers can
// ride the shared core and which must stay embedded in the module that
// needs them, and the core version pair — the identity the loader refuses a
// mismatched pair on (spec/abi.md chapter 1).


/** The import object key a dynamic module's core surface rides (spec/abi.md chapter 6). */
export const RHO_CORE_MODULE = "rho.core";

/**
 * Where a dynamic module's static data (its string-literal pool) sits in the
 * SHARED linear memory. The core instance owns the low region's own static
 * data (its pool, at the plain 4096 the static law fixes) and its bump heap
 * is patched by the loader to start above the dynamic module's data, so the
 * two layouts never collide: [4096, here) is the core instance's reserve,
 * [here, the module's heap start) is the dynamic module's pool, everything
 * above is the shared bump heap both allocate through. The number is the
 * ABI's (one 64 KiB page above the low region) — big enough for a core
 * provider's own literals (the build refuses a provider whose data outgrows
 * the reserve), never a size claim about user data.
 */
export const DYNAMIC_POOL_BASE = 65536;

/**
 * The runtime globals a core instance exports under their registry names,
 * in their fixed global-index order — the order a dynamic module imports
 * them in, so the module's own global-index constants (GLOBAL_HEAP_PTR=0
 * through GLOBAL_STACK_BYTES=3) hold unchanged whether the globals are
 * defined (a static build) or imported (a dynamic build).
 */
export const CORE_GLOBAL_NAMES = ["g_heap_ptr", "g_live_objects", "g_trap_offset", "g_stack"] as const;

/** The core instance's identity export — the version pair the loader checks (spec/abi.md chapter 6). */
export const CORE_VERSION_EXPORT = "__rho_core_version";

/**
 * The core instance's type-registry export — the cross-module identity the
 * link's registry rows resolve through (spec/abi.md chapters 4 and 6): the
 * loader of a linked program walks every linked module's link-record
 * registry rows against this one function, and the STRUCTURAL CONTENT HASH
 * of a type — never a compiler's mangled name, never a module-local tag —
 * decides identity. Two separately compiled modules that name one shape
 * compute one hash, and the registry answers both the ONE canonical id.
 *
 * The signature spells the u64 hash as one wasm i64 (the hash's bit pattern;
 * a host reads it back unsigned). The answer is the canonical type id — ids
 * mint from CORE_TYPE_ID_BASE in first-registration order — or 0, the
 * failure report, when the registry's fixed capacity is full (the loader's
 * refusal names the count).
 */
export const CORE_REGISTRY_EXPORT = "__rho_core_register_type";

/**
 * The registry's canonical ids start here — the same base a module's own
 * compile mints its ids from (chapter 4's id law), so a singleton chain's
 * canonical ids equal the module's local tags and a handle face's consumer
 * can tell ids from failure reports (0 = none) at a glance.
 */
export const CORE_TYPE_ID_BASE = 16;

/**
 * The registry's fixed capacity, in shapes. The region rides the core
 * provider's own reserve — the memory below the dynamic window the provider
 * heap never touches — and its bound is a documented load-time wall like the
 * stdin queue's: a chain whose linked modules carry more named shapes than
 * this refuses at instantiation naming the count, never silently wraps.
 */
export const CORE_REGISTRY_MAX_ENTRIES = 2048;

/** One registry entry's byte width: hash low word, hash high word, canonical id. */
export const CORE_REGISTRY_ENTRY_BYTES = 12;

/**
 * The registry's entry area: the top of the core provider's reserve, ending
 * where the dynamic module's relocated pool begins. 8- and 4-aligned so
 * every i32 access the intern body makes is naturally aligned. The intern
 * probes the region by slot hash — the slot count is the entry capacity, so
 * a full region is exactly the wall — and an entry's id word doubles as the
 * occupancy mark (ids mint from CORE_TYPE_ID_BASE, so zero reads empty).
 */
export const CORE_REGISTRY_ENTRIES_ADDR = 40960;

/** The registry's count cell — the u32 just below the entry area, zeroed by the engine. */
export const CORE_REGISTRY_COUNT_ADDR = CORE_REGISTRY_ENTRIES_ADDR - 4;

/** The lowest byte a core provider's own static data may occupy (the registry sits above it). */
export const CORE_PROVIDER_DATA_LIMIT = CORE_REGISTRY_COUNT_ADDR;

/**
 * The fixed-runtime ordinals whose bodies are module-shaped and therefore
 * NEVER ride the shared core: they dispatch on the module's own type tags,
 * call the module's own drop hooks by absolute index, or carry a
 * module-specific funcref/type intern — a shared body could not name
 * another instance's table. They stay embedded in every module whose
 * inclusion set reaches them (dynamic or static), still calling the
 * importable helpers through the rho.core imports. The gc family (78..85)
 * is module-shaped the same way and additionally refuses the dynamic build
 * outright (a shape table is per-module state), so it is not listed here —
 * the dynamic-core build refuses the gc flags before this classification
 * matters.
 */
const MODULE_SHAPED_FIXED_ORDS = new Set<number>([
  2, // rho_drop — the disposal walk dispatches on the module's own type tags and calls its drop hooks by absolute index
  7, // rho_weak_drop — the weak retirement walks the module's own weak-typed slots
  36, // __rho_drop_child — the dying-marker write is conditional on the module's own hooks
  ...range(62, 78), // the composite-key family — the eq-closure dispatch interns a per-module type and calls into the module's funcref table
  ...range(78, 86), // the cycle-registry family — per-module shape tables (and refused outright in a dynamic build by the flag law)
  97, // __rho_panic_dispatch — the registered hook's call_indirect targets the module's own funcref table (96 stays importable in principle, but rides beside its twin: the pair joins a module together or not at all)
  100, // __rho_closure_register — the keep-alive writes the module's own boundary-region registration table (the host callable's environment lives here)
  101, // rho_js_release — the release door drops ONE row of that same module-side table (the core has none to drop)
  102, // rho_invoke — the dispatch call_indirects through the module's own funcref table: the boundary thunks are the CONSUMER's hoisted bodies, so a core-provided body would read a table the core does not carry (and a core exporting one compiles a body whose table 0 does not exist)
  103, // __rho_handle_drop — the drop walk's per-tag branch hands the dying handle's id to the module's OWN `rho.js_release` import (the core carries none: it has no host objects to release, so a core-provided body would compile a call to an import the core does not declare)
  ...range(104, 111), // the component face's canonical-ABI runtime (rho_cabi_realloc, the raw memcpy, the from-raw builders) — the component face refuses the --lib shape outright (its artifact set is the component pair), so a dynamic module never carries the face, and a core provider shipping the canonical wire's internals it never calls would be dead weight
]);

function range(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i < to; i++) out.push(i);
  return out;
}

/** True when the fixed runtime helper `ord` must stay embedded (never imported from rho.core). */
export function isModuleShapedFixed(ord: number): boolean {
  return MODULE_SHAPED_FIXED_ORDS.has(ord);
}

/**
 * The core identity: the core layer's own major.minor pair — its own
 * counter, not the toolchain's. The numbering restarted at 1.0 when the
 * section gained its record grammar; a core change
 * bumps the minor while the surface stays additive and the major when the
 * core's contract breaks (with abiMajor rising beside it). Two builds of
 * one toolchain carry one pair — the check never fires between them — a
 * core whose major differs cannot serve the module (the runtime's contract
 * moved under it), and a core whose minor is lower than the module's
 * required one lacks surface the module imports. The loader refuses both
 * with a TypeError naming both sides. `coreVersionExports` spells the
 * packed i64 the identity export answers: major in the high half, minor in
 * the low. 1.1 is the type registry's addition (the `__rho_core_register_type`
 * export and the provider reserve's registry region — chapters 4 and 6).
 */
export const RHO_CORE_MAJOR = 1;
export const RHO_CORE_MINOR = 1;

export function coreVersionPair(): { major: number; minor: number } {
  return { major: RHO_CORE_MAJOR, minor: RHO_CORE_MINOR };
}

/**
 * The identity export's packed i64 value: `(major << 32) | minor`, read
 * back unsigned by the loader and split the same way. Packing one i64 keeps
 * the surface at one function — the provider's export list stays the
 * registry plus globals plus this.
 */
export function packedCoreVersion(major: number, minor: number): bigint {
  return (BigInt(major) << 32n) | BigInt(minor);
}

/** Split the identity export's packed i64 back into the pair (the unsigned reading). */
export function unpackedCoreVersion(packed: bigint): { major: number; minor: number } {
  const raw = BigInt.asUintN(64, packed);
  return { major: Number(raw >> 32n), minor: Number(raw & 0xffffffffn) };
}
