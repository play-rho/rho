// The fixed runtime function ordinals (FN_*), moved verbatim from wasm/emit.ts.

// Fixed runtime function indices
export const FN_RHO_ALLOC = 0;
export const FN_RHO_DUP = 1;
export const FN_RHO_DROP = 2;
export const FN_RHO_ALLOC_STRING = 3;
export const FN_RHO_LIVE_OBJECTS = 4;
export const FN_RHO_RAW_ALLOC = 5;
export const FN_RHO_WEAK_DUP = 6;
export const FN_RHO_WEAK_DROP = 7;
export const FN_RHO_WEAK_NEW = 8;
export const FN_RHO_WEAK_UPGRADE = 9;
export const FN_RHO_STR_EQ = 10;
export const FN_RHO_STR_EQ_BORROW = 11;
export const FN_RHO_STR_LEN = 12;
export const FN_RHO_ARRAY_NEW = 13;
export const FN_RHO_ARRAY_PUSH = 14;
export const FN_RHO_ARRAY_POP = 15;
export const FN_RHO_BYTES_NEW = 16;
export const FN_RHO_BYTES_PUSH = 17;
export const FN_RHO_BYTES_GET = 18;
export const FN_RHO_BYTES_LEN = 19;
export const FN_RHO_MAP_NEW = 20;
export const FN_RHO_MAP_SET = 21;
export const FN_RHO_MAP_GET = 22;
export const FN_RHO_MAP_HAS = 23;
export const FN_RHO_MAP_LEN = 24;
export const FN_RHO_SET_NEW = 25;
export const FN_RHO_SET_ADD = 26;
export const FN_RHO_SET_HAS = 27;
export const FN_RHO_SET_LEN = 28;
export const FN_RHO_HASH = 29;
export const FN_RHO_MAP_REMOVE = 30;
export const FN_RHO_SET_REMOVE = 31;
export const FN_RHO_SET_ELEMS = 32;
export const FN_RHO_MAP_KEYS = 33;
export const FN_RHO_MAP_VALUES = 34;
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
export const FN_RHO_BYTES_GET_UNCHECKED = 39;
/**
 * The rich boundary's host-side allocator (see abiwrappers.ts): it hands the
 * host a string-shaped buffer for a parameter. Included only when an export
 * actually carries a rich value — a scalar-only module carries neither it
 * nor a `rho_abi_free` export (which is the runtime's own `rho_drop` under
 * its boundary name — no separate body).
 */
export const FN_RHO_ABI_ALLOC = 40;
/**
 * Bulk-fill twins of the array/bytes allocations (bulkfill.ts): allocate the
 * object like `rho_array_new`/`rho_bytes_new`, then paint data[0..len*stride)
 * with ONE memory.fill of the value's low byte. Included only when a
 * recognized const-value fill loop was rewritten to one.
 */
export const FN_RHO_ARRAY_FILL_NEW = 41;
export const FN_RHO_ARRAY_FILL_NEW8 = 42;
export const FN_RHO_ARRAY_FILL_NEW1 = 43;
export const FN_RHO_BYTES_FILL_NEW = 44;
/**
 * Bytes element write (`set` builtin and the `b[i] = v` sugar, plus the
 * range-analysis-elided sites): bounds-checked `i32.store8` of the value's
 * low byte at data + index, then the receiver's release. Like the checked
 * get, most sites expand in place (the ELEMENT_ACCESS table) and the runtime
 * body catches the shapes the expander refuses.
 */
export const FN_RHO_BYTES_SET = 45;
export const FN_RHO_BYTES_SET_UNCHECKED = 46;
/** `Bytes.new(n)` — the preallocating constructor (checker kind bytes_new_cap). */
export const FN_RHO_BYTES_NEW_CAP = 47;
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
 * The composite boundary's host-side shell allocator (see abiwrappers.ts):
 * `(size, tag) -> ptr`, the ordinary `rho_alloc` handed through, included
 * and exported only when an export's signature carries one of the composite
 * kinds (`struct`, `enum`, `option`, `result` — rho_abi v1).
 */
export const FN_RHO_ABI_ALLOC_OBJ = 50;
// bulkcopy.ts's bulk-region twins (appended so the existing ordinals never
// move; 51/52 because the shell allocator claimed 50 first).
export const FN_RHO_BYTES_COPY = 51;
export const FN_RHO_BYTES_FILL = 52;
// The preallocating collection constructors (the `Type.new(n)` sugar): the
// `rho_bytes_new_cap` object law at the array's 4-slot starter / the hash
// tables' 8-slot starter. Appended so the existing ordinals never move.
export const FN_RHO_ARRAY_NEW_CAP = 53;
export const FN_RHO_MAP_NEW_CAP = 54;
export const FN_RHO_SET_NEW_CAP = 55;
/**
 * Bytes ordering (`<`, `<=`, `>`, `>=` — the lowerer's `collectionCmps`
 * sites): the three-way lexicographic compare the operator sites read
 * against zero. Appended so the existing ordinals never move.
 */
export const FN_RHO_BYTES_CMP_BORROW = 56;
// The `Array.new(count, fill)` constructor and its heap-element twin.
export const FN_RHO_ARRAY_FILL_VAL = 57;
export const FN_RHO_ARRAY_FILL_VAL_H = 58;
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
 * The composite-key hash-table operations (`*_c` below, appended so the
 * existing ordinals never move): the structural-key law's variants, one per
 * scalar-key twin. The key rides as ONE i32 — the heap object pointer the
 * slot stores — with its cached hash and its eq closure as two more params
 * (see emitCompositeKeyOpsDocs); the value keeps its width family, so the
 * map set/get twins carry the narrow, i64 and f64 forms and has/remove carry
 * the narrow and wide-slot-stride forms. Sets have only word slots.
 */
export const FN_RHO_MAP_SET_C = 62;
export const FN_RHO_MAP_SET8_C = 63;
export const FN_RHO_MAP_SET8F_C = 64;
export const FN_RHO_MAP_GET_C = 65;
export const FN_RHO_MAP_GET8_C = 66;
export const FN_RHO_MAP_GET8F_C = 67;
export const FN_RHO_MAP_HAS_C = 68;
export const FN_RHO_MAP_HAS8_C = 69;
export const FN_RHO_MAP_REMOVE_C = 70;
export const FN_RHO_MAP_REMOVE8_C = 71;
export const FN_RHO_SET_ADD_C = 72;
export const FN_RHO_SET_HAS_C = 73;
export const FN_RHO_SET_REMOVE_C = 74;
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
export const FN_RHO_GC_COLLECT = 83;
export const FN_RHO_GC_RESET = 84;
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
 * The panic hook's pair (appended after the trap-record read, so the
 * existing ordinals never move — the pair first rode 95/96 and moved behind
 * rho_trap's 95 when the slices met).
 * `__rho_panic_hook_set(ptr)` moves the registered closure into the hook
 * slot (releasing the previous registration); included exactly when a
 * module's reachable code contains a `setPanicHook` call, which is also the
 * mark that switches `__rho_trap` to its hook-firing body.
 * `__rho_panic_dispatch(hook, info)` reads the funcref-table slot word every
 * closure object carries at +12 — the dispatch operand the fire path's
 * call_indirect pushes.
 */
export const FN_RHO_PANIC_HOOK_SET = 96;
export const FN_RHO_PANIC_DISPATCH = 97;

/**
 * The table doors (appended so the existing ordinals never move): the
 * boundary map/set parameter builders. `rho_abi_table_new(tag)` hands the
 * module's own `rho_map_new` through the 4..9 tag guard — the fresh empty
 * table a JS `Map`/`Set` parameter builds into; `rho_abi_table_insert(obj,
 * kLo, kHi, vLo, vHi, kStr)` dispatches on the receiver's tag and slot-byte
 * size to the borrowed insert family (the `_b` twins — the door does not
 * consume the receiver, the caller's export call does that per the ownership
 * law). Included and exported exactly when a boundary signature carries a
 * `Map` or a `Set` (see the table scan in emitWasm).
 */
export const FN_RHO_ABI_TABLE_NEW = 98;
export const FN_RHO_ABI_TABLE_INSERT = 99;
// The async completion registry (ordinals 111/112, appended after the
// closures-out lane's 100-102 so the existing ordinals never move): the
// delivery-closure push and the resolve's claim.
export const FN_RHO_ASYNC_PUSH = 111;
export const FN_RHO_ASYNC_TAKE = 112;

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
export const FN_JS_RELEASE = 101;
export const FN_RHO_INVOKE = 102;
