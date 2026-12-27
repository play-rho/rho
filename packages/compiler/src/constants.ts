/**
 * The toolchain's bootstrap constants: the scalars a host reads before (or
 * without) any compile — the toolchain version, the ABI pair, the trap and
 * trace memory-layout addresses and kinds, the dynamic core's pool base and
 * the runtime core's entry path. (The built-in host namespace strings stay
 * with the host face — `@play-rho/compiler/host` re-exports them — because
 * their defining modules are the device-group modules a host face loads
 * anyway.)
 *
 * This is a light barrel, not a leaf: every source module here is itself at
 * most a few modules deep from a leaf (`ir.js` → `types.js` → `span.js`,
 * everything else flat), so loading this entry costs fractions of a
 * millisecond where the main entry (`index.js`) costs tens of milliseconds
 * pulling the whole pipeline. Hosts that only key a cache, print a version
 * or read a layout address import this and never reach the parser, the
 * checker or the emitter.
 *
 * The names stay DEFINED in their own modules (this file re-exports them,
 * it does not move them), so the main entry's re-exports and every
 * existing consumer keep working unchanged.
 */

/** The one-version law's toolchain version (`spec/versions.md`). */
export { VERSION } from "./version.js";

/** The compiled bytes' dialect pair a cache keys on and a loader checks. */
export { RHO_ABI_MAJOR, RHO_ABI_MINOR } from "./abi.js";

/**
 * The trap record's layout and kinds — the module's memory cells a host
 * reads after a failure, and the kind constants it names them by.
 */
export {
  TRAP_RECORD_ADDR,
  TRAP_RECORD_SIZE,
  TRAP_KIND_NONE,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_STACK,
  TRAP_KIND_ASSERT,
  TRAP_KIND_EXTERN,
  TRAP_KIND_RESULT_ERR,
  TRAP_KIND_OPTION_NONE,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_NEG_LEN,
  TRAP_KIND_MAP_MUTATED,
  TRAP_KIND_EXTERN_BOUND,
  TRAP_KIND_BOUNDARY_SPAN,
  TRAP_KIND_INVARIANT,
  TRAP_KIND_UNSUPPORTED_SHAPE,
  TRAP_KIND_BUFFER_CHANGED,
  TRAP_KIND_DENSE_INDEX_OOB,
  TRAP_KIND_LIBRARY_BASE,
} from "./ir.js";

/** The allocation log's layout (the leak report's source data). */
export { ALLOC_LOG_STATE_ADDR, ALLOC_LOG_ENTRY_SIZE } from "./ir.js";

/** The shadow call stack's layout (the debug build's trace a host reads). */
export {
  TRACE_STACK_BASE,
  TRACE_STACK_COUNT,
  TRACE_STACK_CAPACITY,
  TRACE_ENTRY_BYTES,
  TRACE_STACK_MAX_FRAMES,
  TRACE_STACK_INIT_CAP,
} from "./ir.js";

/** The dynamic library pool's base address (the component face's core). */
export { DYNAMIC_POOL_BASE } from "./wasm/emit/dynamiccore.js";

/** The compiler's own runtime core, spelled the way imports name it. */
export { CORE_BUILTINS_ENTRY, CORE_BUILTINS_FILES } from "./core-builtins.js";

/**
 * The reserved `core/raw` intrinsic module's constants (the capability
 * boundary's one home): the display path a compile's module list names it
 * by, the one import spelling that reaches it, its embedded source text,
 * and the file list the loader serves. Its defining module is a leaf (the
 * source text is a generated string module), so the light face stays light.
 */
export { CORE_RAW_ENTRY, CORE_RAW_FILES, CORE_RAW_IMPORT_PATH } from "./core-raw.js";
export { CORE_RAW_MOD_RHO } from "./core-raw-src.js";
