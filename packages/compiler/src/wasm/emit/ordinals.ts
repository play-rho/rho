// The fixed runtime function ordinals (FN_*).
//
// The runtime's bodies are included and wired by NAME (emitWasm's indexOf
// over runtimeDefs), so a constant earns its place only when an emitter
// body actually calls `rt(FN_...)`. The fixed rows without one (the
// statistics getters at 89..94, the panic hook's pair at 96/97, the handle
// drop at 103, the component face at 104..110) are reached by name, and a
// call site that needs an ordinal takes the constant, never a literal.
// `test/runtime-ordinals.test.ts` holds every constant below to its
// runtimeDefs row, so inserting a row that moves an ordinal fails loudly.

// Fixed runtime function indices
export const FN_RHO_ALLOC = 0;
export const FN_RHO_DUP = 1;
export const FN_RHO_DROP = 2;
export const FN_RHO_ALLOC_STRING = 3;
export const FN_RHO_RAW_ALLOC = 5;
export const FN_RHO_WEAK_DUP = 6;
export const FN_RHO_WEAK_DROP = 7;
export const FN_RHO_STR_EQ_BORROW = 11;
export const FN_RHO_ARRAY_NEW = 13;
export const FN_RHO_ARRAY_PUSH = 14;
export const FN_RHO_BYTES_NEW = 16;
export const FN_RHO_BYTES_PUSH = 17;
export const FN_RHO_HASH = 29;
/** Disposal-walk helpers (see `emitRhoDropBody`): stack push and slot drop. */
export const FN_RHO_DROP_PUSH = 35;
export const FN_RHO_DROP_CHILD = 36;
/**
 * Bytes-key content equality for the hash tables: reads the buffer pointer
 * each Bytes object carries at +20 (a Bytes data buffer is indirect, unlike a
 * string's inline payload — see `emitRhoBytesEqBorrowBody`).
 */
export const FN_RHO_BYTES_EQ_BORROW = 37;
/** `__rho_trap(kind, index, length, offset, msgPtr, msgLen)`: fill the trap record, then trap. */
export const FN_RHO_TRAP = 38;
/**
 * The shared size-class math, factored out of the free-list push sites (see
 * the allocator comments below): `__rho_class_index(size) -> idx` turns a
 * stated byte size into its class index (the cold push path's only need),
 * and `__rho_class_size(idx) -> bytes` is the inverse the bump paths need to
 * reserve the full class size. The hot pop probes (rho_alloc / rho_raw_alloc)
 * compute the index inline instead — allocation volume makes the call
 * overhead there worth more than the duplicated ladder. Cold-path callers:
 * the disposal walk, rho_weak_drop and the realloc sites push through
 * `__rho_class_index`; the two allocators bump through `__rho_class_size`.
 */
export const FN_RHO_CLASS_SIZE = 48;
export const FN_RHO_CLASS_INDEX = 49;
/**
 * The debug build's shadow-stack push (`__rho_trace_push(namePtr, nameLen,
 * site)`): appends one entry — the CALLER function's pool-interned name and
 * the call site's source offset — to the linear-memory shadow stack (state
 * cells at TRACE_STACK_BASE, entries bump-reserved with doubling growth;
 * see ir.ts). Included only in a debug build, and only when some kept body
 * actually calls.
 */
export const FN_RHO_TRACE_PUSH = 59;
/**
 * The alloc-log side table's helpers (see `emitRhoAllocLogPutBody` and
 * `emitRhoAllocLogRemoveBody`): appended after the trace push so the
 * existing ordinals never move. Included only in a build with the
 * allocation log on — `EmitOptions.allocLog`; a release build leaves both
 * out.
 */
export const FN_RHO_ALLOCLOG_PUT = 60;
export const FN_RHO_ALLOCLOG_REMOVE = 61;
/**
 * The cycle registry's machinery (`EmitOptions.cycleCollector` / `heapReset`;
 * ordinals appended so the existing ones never move). `__rho_gc_push`/`pop`
 * serve the collector's scratch stack (a bump-reserved doubling region whose
 * cells are globals); `__rho_gc_trailer` finds an object's registry trailer
 * through the shape directory; `__rho_gc_walk` runs one shape walk in one of
 * four modes (subtract, mark, flood+count, dispose); `__rho_gc_child` applies
 * one mode to one child pointer; `__rho_gc_dispose_one` kills one gray
 * object; `rho_gc_collect` and `rho_abi_reset` are the two exports.
 */
export const FN_RHO_GC_PUSH = 78;
export const FN_RHO_GC_POP = 79;
export const FN_RHO_GC_TRAILER = 80;
export const FN_RHO_GC_WALK = 81;
export const FN_RHO_GC_DISPOSE_ONE = 82;
export const FN_RHO_GC_CHILD = 85;

/**
 * The trap law's leak answer (`__rho_trap_leaked() -> i32`, appended so the
 * existing ordinals never move): `g_live_objects` minus the entry count the
 * most recent crossing of an export entry recorded — the trapped call's
 * surviving allocations after a trap. A specification export, in every
 * module beside `__rho_live_objects` (see the seeding in emitWasm and the
 * surface order in exportsurface.ts).
 */
export const FN_RHO_TRAP_LEAKED = 86;

/**
 * The memory statistics' counting helpers (ordinals appended so the existing
 * ones never move; see STATS_BASE_ADDR in ir.ts for the region and the
 * counting law). `__rho_stats_alloc`/`__rho_stats_free` are the helpers the
 * allocation tail and the recycle sites call; the six getters are the
 * specification exports every module carries beside `__rho_live_objects`
 * (their bodies read the shared region, so a dynamic-core build imports
 * them like any other non-module-shaped fixed helper).
 */
export const FN_RHO_STATS_ALLOC = 87;
export const FN_RHO_STATS_FREE = 88;

/**
 * The trap record's read side (`rho_trap(ptr: i32, cap: i32) -> i32`,
 * ordinal 95, appended so the existing ordinals never move): the frozen
 * specification export every module carries beside `__rho_live_objects` and
 * its trap-law twin — the host's one supported read of the trap record,
 * copying the record's fixed 24 bytes (the six words the layout table
 * documents) into the caller's buffer and answering 24, or answering 0 when
 * no trap is pending. Reads one record and traps never; calls nothing (the
 * getters at 89..94 carry no FN_ constants for the same reason).
 */
export const FN_RHO_ABI_TRAP_READ = 95;

/**
 * Imported functions come first in the function index space: up to the four
 * compiler-provided shims (`rho.oom` in hook mode, WASI preview1 `fd_write`
 * when it writes output, `fd_read` when it reads input, `proc_exit` when it
 * has a `main` to wrap in `_start`), then one entry per reachable `extern`
 * declaration. `emitWasm` sets this before emitting anything; it runs to
 * completion before another emit starts.
 */

/**
 * The closures-out slice's helpers (ordinals 100..102, appended so the
 * existing ordinals never move), included and exported exactly when a
 * boundary signature carries an `fn` value (the hasFnBoundary scan in
 * emitWasm):
 *
 * - `__rho_closure_register(env)` — the keep-alive the crossing performs:
 *   one strong reference into the module-side registration table per
 *   crossing (the table's cells live in the boundary region, layout.ts).
 * - `rho_js_release(env) -> i32` — the frozen specification export the
 *   host releases a retained callable through: it drops one registration
 *   of `env` (swap-remove; an unknown or already-released `env` is a
 *   no-op) and answers the table's remaining live entries — the count a
 *   test pins.
 * - `rho_invoke(slot, env) -> i32` — the frozen specification export the
 *   host's callables enter: `call_indirect` through `slot` (the boundary
 *   thunk's table slot the fn-kind record rode) with the environment and
 *   the invoke area's base, under the one uniform `(i32, i32) -> i32`
 *   signature every boundary thunk carries.
 */
export const FN_CLOSURE_REGISTER = 100;
