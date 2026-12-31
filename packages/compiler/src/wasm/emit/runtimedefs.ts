// The fixed runtime's definition tables — signatures (runtimeDefs), the text/wide/borrow/inline-enum helper families, the call graph (RUNTIME_DEPS) and the fixed body list — held behind builders so emitWasm's table locals stay table locals.

import { BYTE_SLOT, F64_SLOT, HALF_SLOT, WIDE_SLOT, WORD_SLOT, emitRhoArrayAllocNewBody, emitRhoArrayNewBody, emitRhoArrayNewCapBody, emitRhoArrayPopBody, emitRhoArrayPushBody, emitRhoBytesCopyBody, emitRhoBytesFillBody, emitRhoFillNewBody, emitRhoFillValBody, emitRhoFillValHeapBody, emitRhoWordsCopyBody } from "./collections.js";
import { FN_RHO_ALLOC, FN_RHO_ALLOCLOG_PUT, FN_RHO_ARRAY_NEW, FN_RHO_ARRAY_PUSH, FN_RHO_DROP_PUSH, FN_RHO_GC_PUSH, FN_RHO_RAW_ALLOC, FN_RHO_STATS_ALLOC, FN_RHO_TRACE_PUSH } from "./ordinals.js";
import { emitAsyncPushBody, emitAsyncTakeBody } from "./asyncrt.js";
import { IrModule } from "../../ir.js";
import { TypeTable } from "./typetable.js";
import { ValType } from "../encoder.js";
import { hookFireName, rt, trapTagEmit } from "./state.js";
import { compositeEqCallType, emitCompositeMapGetBody, emitCompositeMapGetInlineBody, emitCompositeMapHasBody, emitCompositeMapSetBody, emitCompositeRemoveBody, emitCompositeSetAddBody } from "./composite.js";
import { emitFmtIntBody, emitRhoAllocStringBody, emitRhoBytesCmpBorrowBody, emitRhoBytesEqBorrowBody, emitRhoFmtCharBody, emitRhoStrCharsBody, emitRhoStrConcatBody, emitRhoStrConcatScalarBody, emitRhoStrEqBody, emitRhoStrEqBorrowBody, emitRhoStrLenBody } from "./strings.js";
import { emitGcChildBody, emitGcCollectBody, emitGcDisposeOneBody, emitGcPopBody, emitGcPushBody, emitGcResetBody, emitGcTrailerBody, emitGcWalkBody } from "./gc.js";
import { emitHashTableNewBody, emitHashTableNewCapBody, emitHashTableSnapshotBody, emitHtSlotLoad, emitRhoHashBody, emitRhoMapGetBody, emitRhoMapGetInlineBody, emitRhoMapHasBody, emitRhoMapRemoveBody, emitRhoMapSetBody, emitRhoSetAddBody, emitRhoSetHasBody, emitRhoSetRemoveBody } from "./hashtable.js";
import { emitRhoAbiAllocBody, emitRhoAbiAllocObjBody, emitRhoAbiTableInsertBody, emitRhoAbiTableNewBody } from "../abiwrappers.js";
import { emitClosureRegisterBody, emitHandleDropBody, emitJsReleaseBody, emitRhoInvokeBody } from "./boundaryfns.js";
import { emitRhoAllocBody, emitRhoAllocLogPutBody, emitRhoAllocLogRemoveBody, emitRhoClassIndexBody, emitRhoClassSizeBody, emitRhoDropPushBody, emitRhoDupBody } from "./alloc.js";
import { emitRhoStatsAllocBody, emitRhoStatsAllocsBody, emitRhoStatsFreeBody, emitRhoStatsFreesBody, emitRhoStatsHighWaterBody, emitRhoStatsHistBody, emitRhoStatsLiveBytesBody, emitRhoStatsPagesBody } from "./stats.js";
import { emitRhoAssertTemplateBody, emitRhoPanicDispatchBody, emitRhoPanicHookSetBody, emitRhoTrapBody, emitRhoTrapLeakedBody, emitRhoTrapReadBody } from "./traps.js";
import { emitRhoBytesGetBody, emitRhoBytesNewBody, emitRhoBytesNewCapBody, emitRhoBytesPushBody, emitRhoBytesSetBody, emitRhoCollectionLenBody } from "./groups.js";
import { emitRhoDropBody, emitRhoDropChildBody } from "./drop.js";
import { emitRhoLiveObjectsBody, emitRhoPrintBody, emitRhoPrintCharBody, emitRhoPrintIntBody, emitRhoReadLineBody } from "./io.js";
import { emitRhoRawAllocBody, emitRhoWeakDropBody, emitRhoWeakDupBody, emitRhoWeakNewBody, emitRhoWeakUpgradeBody, emitRhoWeakUpgradeNicheBody } from "./objects.js";
import {
  emitRhoBytesArrayFromRawBody,
  emitRhoBytesFromRawBody,
  emitRhoCabiReallocBody,
  emitRhoF64ArrayFromRawBody,
  emitRhoRawMemcpyBody,
  emitRhoWideArrayFromRawBody,
  emitRhoWordArrayFromRawBody,
} from "./componentruntime.js";
import { emitRhoStrByteAtBody, emitRhoStrCharAtBody, emitRhoStrCharAtInlineBody, emitRhoStrCharIndexAtBody, emitRhoStrCharsCountBody, emitRhoStrDecodeAtBody, emitRhoStrFromBytesBody, emitRhoStrIndexBuildBody, emitRhoStrIntoBytesBody, emitRhoStrSliceBytesBody } from "./strbytes.js";
import { emitRhoTracePushBody } from "./trace.js";
import { floatHelpers } from "../fmt_float.js";
import { moduleHasDropHooks } from "./gcshape.js";
import { specHelpers } from "../fmt_spec.js";

const I = ValType.I32;
const J = ValType.I64;
const F = ValType.F64;

export function buildRuntimeDefs() {
  // Fixed runtime function signatures (ordinals 0..39; the lazily included
  // wide-slot and borrowed-receiver collection variants follow, then the text
  // helpers). `rho_alloc` takes the allocation site as its third argument in
  // EVERY build — the emitter appends the argument at every call site (see
  // emitAllocSiteArg) — because the failed-grow path files it into the trap
  // record's offset word, not just the alloc-log build's leak-report table.
  const runtimeDefs: [string, number[], number[], boolean][] = [
    ["rho_alloc", [I, I, I], [I], true],
    ["rho_dup", [I], [], false],
    ["rho_drop", [I], [], false],
    ["rho_alloc_string", [I, I], [I], true],
    ["__rho_live_objects", [], [I], true],
    ["rho_raw_alloc", [I], [I], true],
    ["rho_weak_dup", [I], [], false],
    ["rho_weak_drop", [I], [], false],
    ["rho_weak_new", [I], [I], true],
    ["rho_weak_upgrade", [I, I, I], [I], true],
    ["rho_str_eq", [I, I], [I], true],
    ["rho_str_eq_borrow", [I, I], [I], true],
    ["rho_str_len", [I], [I], true],
    ["rho_array_new", [I], [I], true],
    ["rho_array_push", [I, I], [], false],
    ["rho_array_pop", [I], [I], true],
    // Note there are no `rho_array_get` / `rho_array_set` / `rho_array_len`
    // defs here: element access and length are expanded in place at every
    // call site (the demand-driven inclusion treats an inlined site as
    // calling `rho_dup` / `rho_drop` / `__rho_trap` directly), and the
    // lowerer produces no shape the expander refuses, so no module ever
    // demanded those bodies. A call that reaches the emitter without a
    // function index fails loudly (`call to '...' has no function index`).
    ["rho_bytes_new", [], [I], true],
    ["rho_bytes_push", [I, I], [], false],
    ["rho_bytes_get", [I, I], [I], true],
    ["rho_bytes_len", [I], [I], true],
    ["rho_map_new", [I], [I], true],
    // Keys ride as two i32 halves (lo, hi); see the hash-table layout notes.
    ["rho_map_set", [I, I, I, I, I, I, I], [], false],
    ["rho_map_get", [I, I, I, I, I, I, I, I], [I], true],
    ["rho_map_has", [I, I, I, I, I], [I], true],
    ["rho_map_len", [I], [I], true],
    ["rho_set_new", [I], [I], true],
    ["rho_set_add", [I, I, I, I, I], [], false],
    ["rho_set_has", [I, I, I, I, I], [I], true],
    ["rho_set_len", [I], [I], true],
    ["rho_hash", [I, I], [I], true],
    ["rho_map_remove", [I, I, I, I, I, I], [I], true],
    ["rho_set_remove", [I, I, I, I, I], [I], true],
    // Snapshot helpers: walk the live slots of a hash table in slot order
    // (hash-table order, deliberately unspecified) into a fresh Array.
    ["rho_set_elems", [I, I, I], [I], true],
    ["rho_map_keys", [I, I, I], [I], true],
    ["rho_map_values", [I, I, I], [I], true],
    // Disposal-walk helpers: never call back into rho_drop, which is what
    // keeps freeing depth off the Wasm call stack (see emitRhoDropBody).
    ["__rho_drop_push", [I], [], false],
    ["__rho_drop_child", [I], [], false],
    // Bytes-key content equality for the hash tables (key mode 2): reads the
    // indirect buffer pointer each Bytes object carries at +20.
    ["rho_bytes_eq_borrow", [I, I], [I], true],
    // Trap reporting: fills the fixed trap record (ir.ts) with the failing
    // operation's kind, index, length, source offset and message
    // pointer/length, then traps. Included whenever any checked site that can
    // report — a bounds-checked access (inlined or helper), a plain division,
    // a depth-checked prologue or an assert builtin — is in the module.
    ["__rho_trap", [I, I, I, I, I, I], [], false],
    // Unchecked Bytes element access (`getUnchecked`/`setUnchecked` builtins
    // and the range-analysis-elided sites): the checked helper's body with
    // the compare and trap path removed. (Array
    // access has no unchecked runtime twin: it always expands in place.)
    ["rho_bytes_get_unchecked", [I, I], [I], true],
    // The rich boundary's host-side allocator (see wasm/abiwrappers.ts):
    // (len, kind) -> ptr, included only when an export's signature carries
    // a string or a byte buffer. The matching `rho_abi_free` export is the
    // included `rho_drop` itself, under its boundary name — no second body.
    ["rho_abi_alloc", [I, I], [I], true],
    // Bulk-fill allocations (bulkfill.ts): rho_array_new's object law with
    // one memory.fill for the data. The value rides as an i32 whose low byte
    // memory.fill paints across every slot (the recognition only fires on
    // uniform byte patterns, so this reproduces the pushed values exactly).
    ["__rho_array_fill_new", [I, I, I], [I], true],
    ["__rho_array_fill_new8", [I, I, I], [I], true],
    ["__rho_array_fill_new1", [I, I, I], [I], true],
    ["__rho_bytes_fill_new", [I, I], [I], true],
    // Checked / unchecked Bytes element write (`set` builtin, `b[i] = v`
    // sugar, and the range analysis's renamed sites). Ordinals appended after
    // the original 0..44 block so the existing ones never move. Like the
    // checked get, most sites expand in place and no module carries the
    // bodies; they exist for a shape the expander might refuse.
    ["rho_bytes_set", [I, I, I], [], false],
    ["rho_bytes_set_unchecked", [I, I, I], [], false],
    // Bytes.new(n): the preallocating constructor. Same 24-byte object law
    // as rho_bytes_new with the capacity clamped to at least the starter
    // buffer's 8 bytes, so every growth/free-list invariant (the doubled
    // growth, the abandoned sub-16 buffers) stays exactly the plain form's.
    ["rho_bytes_new_cap", [I], [I], true],
    // The shared size-class math (see FN_RHO_CLASS_SIZE): one classification
    // law for every free-list push site, one class-size law for every bump
    // path. The hot pop probes inline the index ladder instead — these two
    // carry the cold copies.
    ["__rho_class_size", [I], [I], true],
    ["__rho_class_index", [I], [I], true],
    // The composite boundary's shell allocator (see wasm/abiwrappers.ts):
    // (size, tag) -> ptr, the ordinary allocator handed through — exported
    // only when an export's signature carries a struct/enum/Option/Result.
    ["rho_abi_alloc_obj", [I, I], [I], true],
    // Bulk copy/fill regions (bulkcopy.ts): one memory.copy (or the scalar
    // twin's own order in the one overlap direction memmove would get wrong)
    // / one memory.fill over a bounds-proven byte window. The offsets ride as
    // i32 args; n <= 0 touches nothing, mirroring a zero-iteration loop.
    ["__rho_bytes_copy", [I, I, I, I, I], [], false],
    ["__rho_bytes_fill", [I, I, I, I], [], false],
    // The preallocating collection constructors (`Type.new(n)` sugar): the
    // rho_bytes_new_cap object law at the plain forms' own starters — the
    // array's 4-slot buffer, the hash tables' 8-slot zero-filled table. The
    // array body is shared across the slot widths (the lazy `_cap1/_cap8/`
    // `_cap8f` variants below pass their SlotWidth); the table bodies by the
    // wide-value stride.
    ["rho_array_new_cap", [I, I], [I], true],
    ["rho_map_new_cap", [I, I], [I], true],
    ["rho_set_new_cap", [I, I], [I], true],
    // Bytes ordering (`<`/`<=`/`>`/`>=`): the three-way lexicographic
    // compare the operator sites read against zero — the equality twin's
    // indirect-buffer reads (a Bytes buffer pointer sits at +20), operands
    // borrowed.
    ["rho_bytes_cmp_borrow", [I, I], [I], true],
    // Array.new(count, fill): the bulk-fill object law with one full-slot
    // store loop (any value, uniform pattern or not). The `_h` twin serves
    // heap-typed fills (string/enum/tuple slots): it turns the caller's one
    // transferred reference into one per slot (dup past slot 0; a zero
    // length drops the caller's). The lowerer traps the negative count at
    // the call site with the located record, so `n` arrives non-negative.
    ["rho_array_fill_val", [I, I, I], [I], true],
    ["rho_array_fill_val_h", [I, I, I], [I], true],
    // The debug build's shadow-stack push: (namePtr, nameLen, site) -> (),
    // appending one entry to the linear-memory trace stack (see ir.ts and
    // emitRhoTracePushBody). Included only in a debug build with at least
    // one kept call site.
    ["__rho_trace_push", [I, I, I], [], false],
    // The alloc-log side table's helpers (ordinals 60/61, appended so the
    // existing ordinals never move): included only in an alloc-log build,
    // where `rho_alloc`'s body files every allocation and the disposal walk
    // removes every death (the fixedDeps closure below carries the edges).
    ["__rho_alloclog_put", [I, I, I], [], false],
    ["__rho_alloclog_remove", [I], [], false],
    // Composite-key hash-table operations (ordinals 62+, appended so the
    // existing ordinals never move): the structural-key law's variants. The
    // key rides ONE i32 — the heap object pointer the slot stores (the
    // lowerer staged the deep copy) — with its cached hash and its eq
    // closure as two more params; the scalar twins' key modes (raw words,
    // string, Bytes) have no meaning here, and the key is always heap, so
    // the twins' kStr/kHeap params disappear. The value keeps the scalar
    // family's width law: the set/get twins carry narrow, i64 (`8`) and f64
    // (`8f`) forms, has/remove carry narrow and wide-slot-stride (`8`)
    // forms, sets keep word slots. The eq closure is consumed (dropped) by
    // every body, exactly like the receiver and the key.
    ["rho_map_set_c", [I, I, I, I, I, I], [], false],
    ["rho_map_set8_c", [I, I, I, I, J, I], [], false],
    ["rho_map_set8f_c", [I, I, I, I, F, I], [], false],
    ["rho_map_get_c", [I, I, I, I, I, I, I], [I], true],
    ["rho_map_get8_c", [I, I, I, I, I, I, I], [I], true],
    ["rho_map_get8f_c", [I, I, I, I, I, I, I], [I], true],
    ["rho_map_has_c", [I, I, I, I], [I], true],
    ["rho_map_has8_c", [I, I, I, I], [I], true],
    ["rho_map_remove_c", [I, I, I, I, I], [I], true],
    ["rho_map_remove8_c", [I, I, I, I, I], [I], true],
    ["rho_set_add_c", [I, I, I, I], [], false],
    ["rho_set_has_c", [I, I, I, I], [I], true],
    ["rho_set_remove_c", [I, I, I, I], [I], true],
    ["rho_map_get_co", [I, I, I, I], [I, I], true],
    ["rho_map_get8_co", [I, I, I, I], [I, J], true],
    ["rho_map_get8f_co", [I, I, I, I], [I, F], true],
    // The cycle registry's collector (ordinals 78+, appended so the existing
    // ordinals never move; see the registry section). Included only in a
    // cycle-collector build — `rho_gc_collect` seeded — except the reset,
    // which a heap-reset build includes alone.
    ["__rho_gc_push", [I], [], false],
    ["__rho_gc_pop", [], [I], true],
    ["__rho_gc_trailer", [I], [I], true],
    ["__rho_gc_walk", [I, I, I], [I], true],
    ["__rho_gc_dispose_one", [I], [], false],
    ["rho_gc_collect", [], [I], true],
    ["rho_abi_reset", [], [I], true],
    ["__rho_gc_child", [I, I, I], [I], true],
    // The trap law's leak answer (ordinal 86, appended so the existing
    // ordinals never move): a specification export in every module, beside
    // `__rho_live_objects` — see the seeding in emitWasm and FN_RHO_TRAP_LEAKED.
    ["__rho_trap_leaked", [], [I], true],
    // The memory statistics (ordinals 87+, appended so the existing
    // ordinals never move; see STATS_BASE_ADDR in ir.ts). The two counting
    // helpers ride whatever module allocates or recycles (their callers'
    // dependency edges pull them in); the six getters are seeded `called`
    // in every build — the specification exports the host and std/memory
    // read, always present, always exported.
    ["__rho_stats_alloc", [I, I], [], false],
    ["__rho_stats_free", [I], [], false],
    ["__rho_stats_allocs", [], [J], true],
    ["__rho_stats_frees", [], [J], true],
    ["__rho_stats_live_bytes", [], [J], true],
    ["__rho_stats_high_water", [], [J], true],
    ["__rho_stats_pages", [], [I], true],
    ["__rho_stats_hist", [I], [I], true],
    // The trap record's read side (ordinal 95, appended so the existing
    // ordinals never move): the frozen specification export `rho_trap(ptr,
    // cap) -> len` every module carries beside `__rho_live_objects` and its
    // trap-law twin — the host's one supported read of the trap record (see
    // FN_RHO_ABI_TRAP_READ and the seeding in emitWasm).
    ["rho_trap", [I, I], [I], true],
    // The panic hook's pair (ordinals 96/97, moved behind rho_trap's 95 when
    // the slices met): the registration store (moves the closure into the
    // hook slot, releases the previous one) and the funcref-table slot read
    // the fire path's call_indirect pushes. Included exactly when a module's
    // reachable code contains a `setPanicHook` call — the same mark that
    // switches `__rho_trap` to its hook-firing body — and the slot reader
    // beside the fire path itself.
    ["__rho_panic_hook_set", [I], [], false],
    ["__rho_panic_dispatch", [I, I], [], false],
    // The table doors (ordinals 98/99, appended so the existing ordinals
    // never move): the boundary map/set kinds' parameter builders. The new
    // door takes the requested table tag (guarded to 4..9, the six table
    // shapes) and the wide bit (the wide-value slot stride; sets are
    // word-only); the insert door takes (obj, keyLo, keyHi, valueLo, valueHi,
    // keyMode) and dispatches on the receiver's tag and slot-byte size to
    // the borrowed insert family — the set twins carry no value halves and
    // the wide twins assemble the one i64 the 8-byte value slot stores.
    ["rho_abi_table_new", [I, I], [I], true],
    ["rho_abi_table_insert", [I, I, I, I, I, I], [], false],
    // The closures-out slice (ordinals 100..102, appended so the existing
    // ordinals never move): the registration table's keep-alive, the host's
    // release door, and the invoke dispatch. Included and exported exactly
    // when a boundary signature carries an `fn` value (the hasFnBoundary
    // scan in emitWasm seeds all three); see wasm/emit/boundaryfns.ts for
    // the bodies and spec/abi.md chapter 5 for the crossing law.
    ["__rho_closure_register", [I], [], false],
    ["rho_js_release", [I], [I], true],
    ["rho_invoke", [I, I], [I], true],
    // The handles' release helper (ordinal 103, appended so the existing
    // ordinals never move): the drop walk's per-tag branch calls it with
    // the dying handle object; the body hands the host table's id back
    // through the module's `rho.js_release` import. Included exactly when
    // the module carries handle declarations (the emitWasm seeding).
    ["__rho_handle_drop", [I], [], false],
    // The component face (ordinals 104..110, appended so the existing
    // ordinals never move): the canonical ABI's allocator and the raw-memory
    // primitives the lift/lower adapters build on. Included when the
    // component face is on (the adapters call them; the engine lowers
    // through the exported realloc), never otherwise.
    ["rho_cabi_realloc", [I, I, I, I], [I], true],
    ["__rho_raw_memcpy", [I, I, I], [], false],
    ["__rho_bytes_from_raw", [I, I], [I], true],
    ["__rho_bytes_array_from_raw", [I, I], [I], true],
    ["__rho_word_array_from_raw", [I, I], [I], true],
    ["__rho_wide_array_from_raw", [I, I], [I], true],
    ["__rho_f64_array_from_raw", [I, I], [I], true],
    // The async completion registry (ordinals 111/112, appended so the
    // existing ordinals never move): the push registers a delivery closure
    // and answers its ticket (the slot index); the take claims it back when
    // the host resolves — the claim clears the slot, so a stale or doubled
    // resolve answers 0 and the caller no-ops. Included exactly when a
    // module's reachable code awaits (the resolve bodies the lowerer
    // synthesizes call both).
    ["__rho_async_push", [I], [I], true],
    ["__rho_async_take", [I], [I], false],
    // The word/wide-slot bulk copy twins and the no-fill construction
    // allocation (bulkcopy.ts's word-slot generalization and the
    // fill-then-overwrite fusion; ordinals 113..117, appended so the
    // existing ordinals never move — the bodies and RUNTIME_DEPS rows
    // appended at the same positions).
    ["__rho_words_copy", [I, I, I, I, I], [], false],
    ["__rho_wides_copy", [I, I, I, I, I], [], false],
    ["__rho_array_alloc_new", [I, I], [I], true],
    ["__rho_array_alloc_new8", [I, I], [I], true],
    ["__rho_array_alloc_new1", [I, I], [I], true],
    // The nullable-pointer Option's weak-upgrade twin (ordinal 118, appended
    // so the existing ordinals never move): the niche repr carries the
    // Option AS the word — 0 is None, the payload pointer is Some — so the
    // upgrade is one dup and no allocation. The call site picks this twin by
    // the Option def's niche flag; the boxed body (ordinal 9) stays for
    // every boxed instantiation. No allocation anywhere in the body (the
    // allocating-helper scan finds none), so the fourth column is false.
    ["rho_weak_upgrade_niche", [I], [I], false],
  ];

  // Helpers for text. Each is included only when the program calls it. They
  // are registered in order, so a helper may call the ones before it. The
  // `calls` arrays name the fixed runtime helpers each body calls (allocation,
  // consumption) as well as their text-group siblings.
  return runtimeDefs;
}

export function buildTextHelpers() {
  const textHelpers: {
    name: string;
    params: number[];
    results: number[];
    /** Runtime functions this one calls; they come into the module with it. */
    calls: string[];
    body: (indexOf: (name: string) => number) => Uint8Array;
  }[] = [
    // The grow sites carry the two size-class helpers (the grow-to-class law
    // reads the class the fresh request lands in, see emitGrowToClassCap).
    { name: "rho_str_concat", params: [I, I], results: [I], calls: ["rho_alloc", "rho_drop", "__rho_class_size", "__rho_class_index"], body: () => emitRhoStrConcatBody() },
    // The scalar-append family: one call appends the formatted scalar to the
    // accumulator's own buffer (see emitRhoStrConcatScalarBody) — the append
    // lever behind `s += "${scalar}"`, no intermediate one-value string.
    { name: "rho_str_concat_char", params: [I, I], results: [I], calls: ["rho_alloc", "rho_drop", "__rho_class_size", "__rho_class_index"], body: () => emitRhoStrConcatScalarBody("char") },
    { name: "rho_str_concat_i32", params: [I, I], results: [I], calls: ["rho_alloc", "rho_drop", "__rho_class_size", "__rho_class_index"], body: () => emitRhoStrConcatScalarBody("i32") },
    { name: "rho_str_concat_byte", params: [I, I], results: [I], calls: ["rho_alloc", "rho_drop", "__rho_class_size", "__rho_class_index"], body: () => emitRhoStrConcatScalarBody("byte") },
    { name: "rho_str_concat_u32", params: [I, I], results: [I], calls: ["rho_alloc", "rho_drop", "__rho_class_size", "__rho_class_index"], body: () => emitRhoStrConcatScalarBody("u32") },
    { name: "rho_str_concat_u64", params: [I, J], results: [I], calls: ["rho_alloc", "rho_drop", "__rho_class_size", "__rho_class_index"], body: () => emitRhoStrConcatScalarBody("u64") },
    { name: "rho_str_concat_i64", params: [I, J], results: [I], calls: ["rho_alloc", "rho_drop", "__rho_class_size", "__rho_class_index"], body: () => emitRhoStrConcatScalarBody("i64") },
    { name: "rho_fmt_i32", params: [I], results: [I], calls: ["rho_alloc"], body: () => emitFmtIntBody(false, true) },
    { name: "rho_fmt_byte", params: [I], results: [I], calls: ["rho_alloc"], body: () => emitFmtIntBody(false, false) },
    { name: "rho_fmt_u32", params: [I], results: [I], calls: ["rho_alloc"], body: () => emitFmtIntBody(false, false) },
    { name: "rho_fmt_i64", params: [J], results: [I], calls: ["rho_alloc"], body: () => emitFmtIntBody(true, true) },
    { name: "rho_fmt_u64", params: [J], results: [I], calls: ["rho_alloc"], body: () => emitFmtIntBody(true, false) },
    { name: "rho_fmt_char", params: [I], results: [I], calls: ["rho_alloc"], body: () => emitRhoFmtCharBody() },
    ...floatHelpers().map((helper) => ({ ...helper, results: helper.results })),
    // The interpolation spec formatters (`${expr:spec}`): each mirrors one
    // documented std/fmt law (see wasm/fmt_spec.ts). They call the bignum
    // primitives registered above them.
    ...specHelpers(),
    { name: "rho_print", params: [I, I, I], results: [], calls: ["rho_drop"], body: () => emitRhoPrintBody() },
    // The direct print twins: same fd/newline signature as rho_print, but the
    // value rides a raw word and the bytes go straight to the host from the
    // print scratch — no heap string, no allocation, no drop.
    { name: "rho_print_i32", params: [I, I, I], results: [], calls: [], body: () => emitRhoPrintIntBody(false, true) },
    { name: "rho_print_byte", params: [I, I, I], results: [], calls: [], body: () => emitRhoPrintIntBody(false, false) },
    { name: "rho_print_u32", params: [I, I, I], results: [], calls: [], body: () => emitRhoPrintIntBody(false, false) },
    { name: "rho_print_i64", params: [I, J, I], results: [], calls: [], body: () => emitRhoPrintIntBody(true, true) },
    { name: "rho_print_u64", params: [I, J, I], results: [], calls: [], body: () => emitRhoPrintIntBody(true, false) },
    { name: "rho_print_char", params: [I, I, I], results: [], calls: [], body: () => emitRhoPrintCharBody() },
    {
      name: "rho_read_line",
      params: [I, I],
      results: [I],
      calls: ["rho_str_concat", "rho_alloc_string", "rho_alloc"],
      body: (indexOf) => emitRhoReadLineBody(indexOf("rho_str_concat")),
    },
    // String decoding: chars()/charAt()/charsCount() share one UTF-8 decode
    // law — every byte that cannot join a well-formed sequence yields U+FFFD,
    // the same replacement an invalid code point gets when a char formats.
    {
      name: "rho_str_chars",
      params: [I, I],
      results: [I],
      calls: ["rho_array_new", "rho_array_push", "rho_dup", "rho_drop"],
      body: (indexOf) => emitRhoStrCharsBody(indexOf("rho_array_new"), indexOf("rho_array_push")),
    },
    // The no-snapshot `for c in s` decode step (see emitRhoStrDecodeAtBody):
    // one call per character, the scalar and its byte width packed into the
    // one i32 answer. Zero allocation — the loop walks the string's own
    // bytes in place instead of materializing an Array[char].
    {
      name: "rho_str_decode_at",
      params: [I, I],
      results: [I],
      calls: ["rho_drop"],
      body: () => emitRhoStrDecodeAtBody(true),
    },
    {
      name: "rho_str_char_at",
      params: [I, I, I, I],
      results: [I],
      calls: ["rho_alloc", "rho_drop", "rho_str_index_build"],
      body: (indexOf) => emitRhoStrCharAtBody(indexOf("rho_str_index_build")),
    },
    {
      name: "rho_str_chars_count",
      params: [I],
      results: [I],
      calls: ["rho_drop"],
      body: () => emitRhoStrCharsCountBody(),
    },
    // The side index's one builder (see emitRhoStrIndexBuildBody): the cold
    // path every constant-time character reader shares — a count walk, one
    // exact raw allocation, a fill walk, the slot store. Called only through
    // a reader whose slot answered "not built".
    {
      name: "rho_str_index_build",
      params: [I],
      results: [I],
      calls: ["rho_raw_alloc"],
      body: () => emitRhoStrIndexBuildBody(),
    },
    // s.byteAt(i): one UTF-8 byte read, bounds-checked with the element
    // access's kind-1 record (the call site staged in g_trap_offset).
    {
      name: "rho_str_byte_at",
      params: [I, I],
      results: [I],
      calls: ["rho_drop", "__rho_trap"],
      body: () => emitRhoStrByteAtBody(),
    },
    // s.sliceBytes(a, b): the byte window copied verbatim into a fresh
    // string, validated at creation with the slice sugar's own law.
    {
      name: "rho_str_slice_bytes",
      params: [I, I, I],
      results: [I],
      calls: ["rho_alloc", "rho_drop", "__rho_trap"],
      body: () => emitRhoStrSliceBytesBody(),
    },
    // s.charIndexAt(b): the byte offset's character index — the side
    // index's reverse mapping, binary-searched; the offset is bounds-checked
    // inclusive (b == len answers the scalar count).
    {
      name: "rho_str_char_index_at",
      params: [I, I],
      results: [I],
      calls: ["rho_drop", "__rho_trap", "rho_str_index_build"],
      body: (indexOf) => emitRhoStrCharIndexAtBody(indexOf("rho_str_index_build")),
    },
    // string.from_bytes / string.from_bytes_lossy: one decoder, two laws —
    // strict=1 answers Option[string] (None on any ill-formed byte), strict=0
    // always builds the U+FFFD-replaced string. param 2/3 carry the
    // Option[string] type id and size for the strict path (zeros on lossy).
    {
      name: "rho_str_from_bytes",
      params: [I, I, I, I],
      results: [I],
      calls: ["rho_alloc", "rho_dup", "rho_drop", "rho_bytes_new", "rho_bytes_push"],
      body: () => emitRhoStrFromBytesBody(),
    },
    // s.intoBytes(): the string's bytes move into a fresh exact-capacity
    // Bytes buffer; the string is consumed.
    {
      name: "rho_str_into_bytes",
      params: [I],
      results: [I],
      calls: ["rho_alloc", "rho_raw_alloc", "rho_drop"],
      body: () => emitRhoStrIntoBytesBody(),
    },
    // The interpolated-message assertion trap (see the lowering of the
    // assert family's template messages and emitRhoAssertTemplateBody):
    // included only when a template message actually formats.
    {
      name: "__rho_assert_template",
      params: [I, I],
      results: [],
      calls: ["__rho_trap"],
      body: (indexOf) => emitRhoAssertTemplateBody(indexOf("__rho_trap")),
    },
  ];

  /**
   * Wide-slot variants of the collection runtime (see `SlotWidth`): 8-byte
   * slots for i64 and f64 array elements and map values. Like the text
   * helpers, each is included only when the program calls it (directly or
   * through the snapshot variants below), so a program that never puts a wide
   * scalar into a collection never carries their code. The lowerer picks these
   * from the static element/value type at each call site.
   *
   * Suffix law: `8` = 8-byte i64 slot (i64 params/results), `8f` = 8-byte f64
   * slot (f64 params/results). The bodies are shared — every emitter is
   * parameterized over `SlotWidth`, and only the load/store opcodes and local
   * types differ. Helpers whose behavior depends only on the slot byte width
   * (`rho_map_new8` / `rho_map_has8` / `rho_map_remove8`, and the `_v8`
   * table-stride marker) exist once and serve both wide value types.
   */
  return textHelpers;
}

export function buildWideDefs() {
  const wideDefs: {
    name: string;
    params: number[];
    results: number[];
    /** Wide variants this one calls; they come into the module with it. */
    calls: string[];
    body: (indexOf: (name: string) => number) => Uint8Array;
  }[] = [
    // Byte-packed Array[byte] (`1` suffix, one byte per element): the same
    // bodies as the word-slot array at slot size 1 — new allocates cap bytes,
    // push stores the value's low byte, pop loads it back.
    { name: "rho_array_new1", params: [I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewBody(BYTE_SLOT) },
    { name: "rho_array_push1", params: [I, I], results: [], calls: ["rho_drop", "rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitRhoArrayPushBody(BYTE_SLOT) },
    { name: "rho_array_pop1", params: [I], results: [I], calls: ["rho_drop", "__rho_trap"], body: () => emitRhoArrayPopBody(BYTE_SLOT) },
    { name: "rho_array_new8", params: [I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewBody(WIDE_SLOT) },
    // Half-packed scalar arrays (`2` suffix, Array[f16]/Array[bf16], item
    // 130): the same bodies at slot size 2 — new allocates cap*2 bytes, push
    // stores the value's low half, pop loads it back zero-extended (the
    // pattern rides the i32 lane). get/set expand in place like the wide
    // families (ELEMENT_ACCESS routes `rho_array_get2`/`set2` to the
    // expander), so no get/set runtime body exists.
    { name: "rho_array_new2", params: [I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewBody(HALF_SLOT) },
    { name: "rho_array_push2", params: [I, I], results: [], calls: ["rho_drop", "rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitRhoArrayPushBody(HALF_SLOT) },
    { name: "rho_array_pop2", params: [I], results: [I], calls: ["rho_drop", "__rho_trap"], body: () => emitRhoArrayPopBody(HALF_SLOT) },
    { name: "rho_array_push8", params: [I, J], results: [], calls: ["rho_drop", "rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitRhoArrayPushBody(WIDE_SLOT) },
    { name: "rho_array_pop8", params: [I], results: [J], calls: ["rho_drop", "__rho_trap"], body: () => emitRhoArrayPopBody(WIDE_SLOT) },
    { name: "rho_array_new8f", params: [I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewBody(F64_SLOT) },
    { name: "rho_array_push8f", params: [I, F], results: [], calls: ["rho_drop", "rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitRhoArrayPushBody(F64_SLOT) },
    { name: "rho_array_pop8f", params: [I], results: [F], calls: ["rho_drop", "__rho_trap"], body: () => emitRhoArrayPopBody(F64_SLOT) },
    // The preallocating constructor's width twins (the suffix attaches after
    // the `_cap` marker, like the plain `rho_array_new1/8/8f` family).
    { name: "rho_array_new_cap1", params: [I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewCapBody(BYTE_SLOT) },
    { name: "rho_array_new_cap2", params: [I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewCapBody(HALF_SLOT) },
    { name: "rho_array_new_cap8", params: [I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewCapBody(WIDE_SLOT) },
    { name: "rho_array_new_cap8f", params: [I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewCapBody(F64_SLOT) },
    // The `Array.new(count, fill)` constructor's width twins: byte-packed
    // and wide-slot fills (scalar elements only — a heap-typed fill is a
    // word-slot concern and rides the fixed `rho_array_fill_val_h`).
    { name: "rho_array_fill_val1", params: [I, I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoFillValBody(BYTE_SLOT) },
    { name: "rho_array_fill_val2", params: [I, I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoFillValBody(HALF_SLOT) },
    { name: "rho_array_fill_val8", params: [I, J, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoFillValBody(WIDE_SLOT) },
    { name: "rho_array_fill_val8f", params: [I, F, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoFillValBody(F64_SLOT) },
    // Like the word-slot access, every wide get/set expands in place (the
    // ELEMENT_ACCESS table routes the call to the expander), so no wide
    // get/set runtime body exists to include.
    // Wide map values ride 24-byte slots with the value at the same +12
    // offset (see the hash-table layout notes); every helper that walks the
    // table must probe with the matching stride, and the map object records
    // its slot size at +28 for the drop disposal. map_get8/8f store the value
    // into the Option's 8-byte payload and still return the Option pointer.
    { name: "rho_map_set8", params: [I, I, I, J, I, I, I], results: [], calls: ["rho_drop", "rho_hash", "rho_raw_alloc", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapSetBody(WIDE_SLOT) },
    { name: "rho_map_get8", params: [I, I, I, I, I, I, I, I], results: [I], calls: ["rho_alloc", "rho_drop", "rho_hash", "rho_str_eq_borrow"], body: () => emitRhoMapGetBody(WIDE_SLOT) },
    { name: "rho_map_set8f", params: [I, I, I, F, I, I, I], results: [], calls: ["rho_drop", "rho_hash", "rho_raw_alloc", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapSetBody(F64_SLOT) },
    { name: "rho_map_get8f", params: [I, I, I, I, I, I, I, I], results: [I], calls: ["rho_alloc", "rho_drop", "rho_hash", "rho_str_eq_borrow"], body: () => emitRhoMapGetBody(F64_SLOT) },
    // `has` / `remove` / `new` never touch the value's Wasm type — only the
    // slot stride — so one `8` body serves i64- and f64-valued maps alike.
    { name: "rho_map_has8", params: [I, I, I, I, I], results: [I], calls: ["rho_drop", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapHasBody(true) },
    { name: "rho_map_remove8", params: [I, I, I, I, I, I], results: [I], calls: ["rho_drop", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapRemoveBody(true) },
    // A wide-value map's initial slot array must match its 24-byte stride.
    { name: "rho_map_new8", params: [I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitHashTableNewBody(true) },
    // Same for the hint-sized constructor.
    { name: "rho_map_new_cap8", params: [I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitHashTableNewCapBody(true) },
    // Snapshots of wide entries: the entry width picks the load/push width,
    // the table width picks the slot stride. Set elements and map keys ride
    // the 8-byte key field (16-byte slots); a wide map value lives at +16
    // (24-byte slots). Name suffixes: `8` = i64 entry, `8f` = f64 entry,
    // `_v8` = wide-value table.
    // Byte-element snapshots (Set[byte] / Map[byte, V] keys / Map[K, byte]
    // values): the table entry loads exactly like the word variants (scalar
    // keys and narrow values ride the table's key field as words), but the
    // fresh result array is byte-packed, so new1/push1 build it.
    {
      name: "rho_set_elems1",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new1", "rho_array_push1", "rho_dup", "rho_drop"],
      body: (indexOf) => emitHashTableSnapshotBody(true, WORD_SLOT, false, indexOf("rho_array_new1"), indexOf("rho_array_push1")),
    },
    {
      name: "rho_map_keys1",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new1", "rho_array_push1", "rho_dup", "rho_drop"],
      body: (indexOf) => emitHashTableSnapshotBody(true, WORD_SLOT, false, indexOf("rho_array_new1"), indexOf("rho_array_push1")),
    },
    {
      name: "rho_map_values1",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new1", "rho_array_push1", "rho_dup", "rho_drop"],
      body: (indexOf) => emitHashTableSnapshotBody(false, WORD_SLOT, false, indexOf("rho_array_new1"), indexOf("rho_array_push1")),
    },
    {
      name: "rho_set_elems8",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8", "rho_array_push8", "rho_dup", "rho_drop"],
      body: (indexOf) => emitHashTableSnapshotBody(true, WIDE_SLOT, false, indexOf("rho_array_new8"), indexOf("rho_array_push8")),
    },
    {
      name: "rho_map_keys8",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8", "rho_array_push8", "rho_dup", "rho_drop"],
      body: (indexOf) => emitHashTableSnapshotBody(true, WIDE_SLOT, false, indexOf("rho_array_new8"), indexOf("rho_array_push8")),
    },
    {
      name: "rho_map_keys_v8",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new", "rho_array_push", "rho_dup", "rho_drop"],
      // Narrow keys, wide-value table (i64 or f64 values): the snapshot array
      // is a word-slot Array[K], so the base array pair builds it.
      body: () => emitHashTableSnapshotBody(true, WORD_SLOT, true, rt(FN_RHO_ARRAY_NEW), rt(FN_RHO_ARRAY_PUSH)),
    },
    {
      name: "rho_map_keys8_v8",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8", "rho_array_push8", "rho_dup", "rho_drop"],
      body: (indexOf) => emitHashTableSnapshotBody(true, WIDE_SLOT, true, indexOf("rho_array_new8"), indexOf("rho_array_push8")),
    },
    {
      name: "rho_map_values8",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8", "rho_array_push8", "rho_dup", "rho_drop"],
      body: (indexOf) => emitHashTableSnapshotBody(false, WIDE_SLOT, true, indexOf("rho_array_new8"), indexOf("rho_array_push8")),
    },
    {
      name: "rho_map_values8f",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8f", "rho_array_push8f", "rho_dup", "rho_drop"],
      body: (indexOf) => emitHashTableSnapshotBody(false, F64_SLOT, true, indexOf("rho_array_new8f"), indexOf("rho_array_push8f")),
    },

    // Per-slot walkers for the no-snapshot `for` loops (see lower.ts's
    // lowerForOverTable): the loop owns the receiver across the whole walk —
    // the modification-generation check at the top of every iteration keeps
    // the table frozen, so cap, data and the slot fields stay valid — and
    // each call reads ONE field of ONE slot. `rho_ht_live` answers the live
    // test; `rho_ht_key` / `rho_ht_val` load an entry and return it OWNED
    // (a narrow heap entry is dup'd, the table keeps its own reference; an
    // 8-byte entry is always a scalar). The slot stride comes from the
    // object's own +28 word, so one body serves the narrow and the
    // wide-value layout; the suffix is the entry's Wasm width only.
    { name: "rho_ht_live", params: [I, I], results: [I], calls: ["rho_drop"], body: () => emitHtSlotLoad("ctrl", WORD_SLOT, true) },
    { name: "rho_ht_key", params: [I, I, I], results: [I], calls: ["rho_dup", "rho_drop"], body: () => emitHtSlotLoad("key", WORD_SLOT, true) },
    { name: "rho_ht_key8", params: [I, I], results: [J], calls: ["rho_drop"], body: () => emitHtSlotLoad("key", WIDE_SLOT, true) },
    { name: "rho_ht_val", params: [I, I, I], results: [I], calls: ["rho_dup", "rho_drop"], body: () => emitHtSlotLoad("val", WORD_SLOT, true) },
    { name: "rho_ht_val8", params: [I, I], results: [J], calls: ["rho_drop"], body: () => emitHtSlotLoad("val", WIDE_SLOT, true) },
    { name: "rho_ht_val8f", params: [I, I], results: [F], calls: ["rho_drop"], body: () => emitHtSlotLoad("val", F64_SLOT, true) },

    // Borrowed-receiver twins of the wide collection helpers (`_b` suffix,
    // always last after every width suffix). Bodies are identical except they
    // leave the receiver's reference with the caller: the RC pass emits a
    // borrowed call only when the receiver local provably stays owned across
    // the call, so the runtime must not drop it. Every one is included only
    // when the program actually reaches a borrowed call site.
    { name: "rho_array_push1_b", params: [I, I], results: [], calls: ["rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitRhoArrayPushBody(BYTE_SLOT, false) },
    { name: "rho_array_pop1_b", params: [I], results: [I], calls: ["__rho_trap"], body: () => emitRhoArrayPopBody(BYTE_SLOT, false) },
    { name: "rho_array_push8_b", params: [I, J], results: [], calls: ["rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitRhoArrayPushBody(WIDE_SLOT, false) },
    { name: "rho_array_pop8_b", params: [I], results: [J], calls: ["__rho_trap"], body: () => emitRhoArrayPopBody(WIDE_SLOT, false) },
    { name: "rho_array_push8f_b", params: [I, F], results: [], calls: ["rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitRhoArrayPushBody(F64_SLOT, false) },
    { name: "rho_array_pop8f_b", params: [I], results: [F], calls: ["__rho_trap"], body: () => emitRhoArrayPopBody(F64_SLOT, false) },
    // (No borrowed get/set twins: element access always expands in place.)
    { name: "rho_map_set8_b", params: [I, I, I, J, I, I, I], results: [], calls: ["rho_drop", "rho_hash", "rho_raw_alloc", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapSetBody(WIDE_SLOT, false) },
    { name: "rho_map_get8_b", params: [I, I, I, I, I, I, I, I], results: [I], calls: ["rho_alloc", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetBody(WIDE_SLOT, false) },
    { name: "rho_map_set8f_b", params: [I, I, I, F, I, I, I], results: [], calls: ["rho_drop", "rho_hash", "rho_raw_alloc", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapSetBody(F64_SLOT, false) },
    { name: "rho_map_get8f_b", params: [I, I, I, I, I, I, I, I], results: [I], calls: ["rho_alloc", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetBody(F64_SLOT, false) },
    { name: "rho_map_has8_b", params: [I, I, I, I, I], results: [I], calls: ["rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapHasBody(true, false) },
    { name: "rho_map_remove8_b", params: [I, I, I, I, I, I], results: [I], calls: ["rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapRemoveBody(true, false) },
    {
      name: "rho_set_elems8_b",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8", "rho_array_push8", "rho_dup"],
      body: (indexOf) => emitHashTableSnapshotBody(true, WIDE_SLOT, false, indexOf("rho_array_new8"), indexOf("rho_array_push8"), false),
    },
    {
      name: "rho_map_keys8_b",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8", "rho_array_push8", "rho_dup"],
      body: (indexOf) => emitHashTableSnapshotBody(true, WIDE_SLOT, false, indexOf("rho_array_new8"), indexOf("rho_array_push8"), false),
    },
    {
      name: "rho_map_keys_v8_b",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new", "rho_array_push", "rho_dup"],
      body: () => emitHashTableSnapshotBody(true, WORD_SLOT, true, rt(FN_RHO_ARRAY_NEW), rt(FN_RHO_ARRAY_PUSH), false),
    },
    {
      name: "rho_map_keys8_v8_b",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8", "rho_array_push8", "rho_dup"],
      body: (indexOf) => emitHashTableSnapshotBody(true, WIDE_SLOT, true, indexOf("rho_array_new8"), indexOf("rho_array_push8"), false),
    },
    {
      name: "rho_map_values8_b",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8", "rho_array_push8", "rho_dup"],
      body: (indexOf) => emitHashTableSnapshotBody(false, WIDE_SLOT, true, indexOf("rho_array_new8"), indexOf("rho_array_push8"), false),
    },
    {
      name: "rho_map_values8f_b",
      params: [I, I, I],
      results: [I],
      calls: ["rho_array_new8f", "rho_array_push8f", "rho_dup"],
      body: (indexOf) => emitHashTableSnapshotBody(false, F64_SLOT, true, indexOf("rho_array_new8f"), indexOf("rho_array_push8f"), false),
    },
  ];

  /**
   * Borrowed-receiver twins of the word-slot collection helpers (`_b` suffix),
   * plus `rho_str_len_b` (same receiver law, string flavor).
   * Like the wide variants, each is included only when the program calls it:
   * a program whose every collection call keeps the receiver alive through a
   * dup never carries any borrowed body. The RC pass (packages/compiler/src/rc.ts)
   * decides per call site between `dup` + owned call and the borrowed call;
   * see `BORROW_RECEIVER` there for the matching name set.
   */
  return wideDefs;
}

export function buildBorrowDefs() {
  const borrowDefs: {
    name: string;
    params: number[];
    results: number[];
    calls: string[];
    body: (indexOf: (name: string) => number) => Uint8Array;
  }[] = [
    { name: "rho_array_push_b", params: [I, I], results: [], calls: ["rho_raw_alloc"], body: () => emitRhoArrayPushBody(WORD_SLOT, false) },
    { name: "rho_array_pop_b", params: [I], results: [I], calls: ["__rho_trap"], body: () => emitRhoArrayPopBody(WORD_SLOT, false) },
    // (No borrowed Array get/set/len twins: Array element access and length
    // always expand in place, whatever the receiver's ownership. The Bytes
    // get/set twins live further down, next to their owned bodies: a Bytes
    // access whose shape the inliner refuses stays a real call.)
    // String length's borrowed twin: the owned body loads the byte count at
    // +12 and drops the receiver, exactly the collection-len law.
    { name: "rho_str_len_b", params: [I], results: [I], calls: [], body: () => emitRhoStrLenBody(false) },
    { name: "rho_bytes_push_b", params: [I, I], results: [], calls: ["rho_raw_alloc", "__rho_class_size", "__rho_class_index"], body: () => emitRhoBytesPushBody(false) },
    { name: "rho_bytes_get_b", params: [I, I], results: [I], calls: ["__rho_trap"], body: () => emitRhoBytesGetBody(false) },
    { name: "rho_bytes_set_b", params: [I, I, I], results: [], calls: ["__rho_trap"], body: () => emitRhoBytesSetBody(false) },
    // Unchecked borrowed twins: no check, no trap path.
    { name: "rho_bytes_get_unchecked_b", params: [I, I], results: [I], calls: [], body: () => emitRhoBytesGetBody(false, false) },
    { name: "rho_bytes_set_unchecked_b", params: [I, I, I], results: [], calls: [], body: () => emitRhoBytesSetBody(false, false) },
    { name: "rho_bytes_len_b", params: [I], results: [I], calls: [], body: () => emitRhoCollectionLenBody(false) },
    { name: "rho_map_set_b", params: [I, I, I, I, I, I, I], results: [], calls: ["rho_drop", "rho_hash", "rho_raw_alloc", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapSetBody(WORD_SLOT, false) },
    { name: "rho_map_get_b", params: [I, I, I, I, I, I, I, I], results: [I], calls: ["rho_alloc", "rho_dup", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetBody(WORD_SLOT, false) },
    { name: "rho_map_has_b", params: [I, I, I, I, I], results: [I], calls: ["rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapHasBody(false, false) },
    { name: "rho_map_len_b", params: [I], results: [I], calls: [], body: () => emitRhoCollectionLenBody(false) },
    { name: "rho_set_add_b", params: [I, I, I, I, I], results: [], calls: ["rho_drop", "rho_hash", "rho_raw_alloc", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoSetAddBody(false) },
    { name: "rho_set_has_b", params: [I, I, I, I, I], results: [I], calls: ["rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoSetHasBody(false) },
    { name: "rho_set_len_b", params: [I], results: [I], calls: [], body: () => emitRhoCollectionLenBody(false) },
    { name: "rho_map_remove_b", params: [I, I, I, I, I, I], results: [I], calls: ["rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapRemoveBody(false, false) },
    { name: "rho_set_remove_b", params: [I, I, I, I, I], results: [I], calls: ["rho_alloc", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoSetRemoveBody(false) },
    { name: "rho_set_elems1_b", params: [I, I, I], results: [I], calls: ["rho_array_new1", "rho_array_push1", "rho_dup"], body: (indexOf) => emitHashTableSnapshotBody(true, WORD_SLOT, false, indexOf("rho_array_new1"), indexOf("rho_array_push1"), false) },
    { name: "rho_map_keys1_b", params: [I, I, I], results: [I], calls: ["rho_array_new1", "rho_array_push1", "rho_dup"], body: (indexOf) => emitHashTableSnapshotBody(true, WORD_SLOT, false, indexOf("rho_array_new1"), indexOf("rho_array_push1"), false) },
    { name: "rho_map_values1_b", params: [I, I, I], results: [I], calls: ["rho_array_new1", "rho_array_push1", "rho_dup"], body: (indexOf) => emitHashTableSnapshotBody(false, WORD_SLOT, false, indexOf("rho_array_new1"), indexOf("rho_array_push1"), false) },
    { name: "rho_set_elems_b", params: [I, I, I], results: [I], calls: ["rho_array_new", "rho_array_push", "rho_dup"], body: () => emitHashTableSnapshotBody(true, WORD_SLOT, false, rt(FN_RHO_ARRAY_NEW), rt(FN_RHO_ARRAY_PUSH), false) },
    { name: "rho_map_keys_b", params: [I, I, I], results: [I], calls: ["rho_array_new", "rho_array_push", "rho_dup"], body: () => emitHashTableSnapshotBody(true, WORD_SLOT, false, rt(FN_RHO_ARRAY_NEW), rt(FN_RHO_ARRAY_PUSH), false) },
    { name: "rho_map_values_b", params: [I, I, I], results: [I], calls: ["rho_array_new", "rho_array_push", "rho_dup"], body: () => emitHashTableSnapshotBody(false, WORD_SLOT, false, rt(FN_RHO_ARRAY_NEW), rt(FN_RHO_ARRAY_PUSH), false) },
    // Borrowed twins of the per-slot walkers: the loop's receiver stays owned
    // across the whole walk, so rc-insert rewrites every walker call to these.
    { name: "rho_ht_live_b", params: [I, I], results: [I], calls: [], body: () => emitHtSlotLoad("ctrl", WORD_SLOT, false) },
    { name: "rho_ht_key_b", params: [I, I, I], results: [I], calls: ["rho_dup"], body: () => emitHtSlotLoad("key", WORD_SLOT, false) },
    { name: "rho_ht_key8_b", params: [I, I], results: [J], calls: [], body: () => emitHtSlotLoad("key", WIDE_SLOT, false) },
    { name: "rho_ht_val_b", params: [I, I, I], results: [I], calls: ["rho_dup"], body: () => emitHtSlotLoad("val", WORD_SLOT, false) },
    { name: "rho_ht_val8_b", params: [I, I], results: [J], calls: [], body: () => emitHtSlotLoad("val", WIDE_SLOT, false) },
    { name: "rho_ht_val8f_b", params: [I, I], results: [F], calls: [], body: () => emitHtSlotLoad("val", F64_SLOT, false) },
    // Borrowed twin of the single-scalar UTF-8 decode step (see textHelpers).
    { name: "rho_str_decode_at_b", params: [I, I], results: [I], calls: [], body: () => emitRhoStrDecodeAtBody(false) },
  ];

  /**
   * The INLINE-enum lookup helpers (`_o` suffix): the flavors the lowerer
   * picks when the answer's Option type is an INLINE enum (see
   * `EnumDef.inline` in types.ts). Each answers the flat (tag, value) pair —
   * 0 = Some with the scalar payload, 1 = None — as two wasm results the
   * caller collects into the Option group's own consecutive locals. No
   * allocation anywhere, no optTypeId/optSize pair (there is no object to
   * build), and no value dup (an inline payload is a scalar). Included only
   * when the program reaches such a call site, like every other group.
   */
  return borrowDefs;
}

export function buildInlineEnumDefs() {
  const inlineEnumDefs: {
    name: string;
    params: number[];
    results: number[];
    /** Runtime helpers this one calls; they come into the module with it. */
    calls: string[];
    body: (indexOf: (name: string) => number) => Uint8Array;
  }[] = [
    { name: "rho_map_get_o", params: [I, I, I, I, I], results: [I, I], calls: ["rho_drop", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetInlineBody(WORD_SLOT) },
    { name: "rho_map_get8_o", params: [I, I, I, I, I], results: [I, J], calls: ["rho_drop", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetInlineBody(WIDE_SLOT) },
    { name: "rho_map_get8f_o", params: [I, I, I, I, I], results: [I, F], calls: ["rho_drop", "rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetInlineBody(F64_SLOT) },
    { name: "rho_str_char_at_o", params: [I, I], results: [I, I], calls: ["rho_drop", "rho_str_index_build"], body: (indexOf) => emitRhoStrCharAtInlineBody(indexOf("rho_str_index_build")) },
    // The borrowed-receiver twins (rc-insert's scan-proven rewrite composes
    // the blind `_b` suffix): the identical lookup, the receiver's reference
    // left with the caller.
    { name: "rho_map_get_o_b", params: [I, I, I, I, I], results: [I, I], calls: ["rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetInlineBody(WORD_SLOT, false) },
    { name: "rho_map_get8_o_b", params: [I, I, I, I, I], results: [I, J], calls: ["rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetInlineBody(WIDE_SLOT, false) },
    { name: "rho_map_get8f_o_b", params: [I, I, I, I, I], results: [I, F], calls: ["rho_hash", "rho_str_eq_borrow", "rho_bytes_eq_borrow"], body: () => emitRhoMapGetInlineBody(F64_SLOT, false) },
  ];

  // A helper is put in when the program calls it, or when a helper that is in
  // calls it. The fixed runtime's inter-helper edges are discovered
  // mechanically below (every candidate body is emitted once and scanned —
  // see `scanBodyCalls`), so the inclusion sets can never drift from the
  // bodies; the wide-slot, borrowed-receiver and text groups declare their
  // edges in the `calls` arrays above. A validation pass before assembly
  // re-scans every included body and fails loudly if an edge was missed.

  // --- Reachability over the merged IR: drop user functions nothing can call. ---
  // Roots: `main` (the `_start` wrapper calls it) and every `pub fn` export —
  // exported functions are module entry points the host may call at any time,
  // so the demand-driven runtime must include what they reach too. A library
  // build takes `main` out of the root set (its API is the pub exports
  // alone), so a `main` the exports never call is dead code like any other.
  // Edges:
  // direct `call` targets by name, and the hoisted closure bodies and
  // fn-reference thunks an `allocClosure` names through its funcref-table
  // slot. A `call_indirect` needs a closure env object, and the only
  // instruction that creates one is `allocClosure`, so a slot referenced only
  // from dead code can never reach the table at runtime. The walk recurses
  // through `if` and `while` exactly like collectCalled below.
  return inlineEnumDefs;
}

export function buildFixedBodyEmitters(module: IrModule, funcIndices: Map<string, number>, types: TypeTable) {
  const fixedBodyEmitters: (() => Uint8Array)[] = [
    emitRhoAllocBody,
    emitRhoDupBody,
    () => emitRhoDropBody(module, (name) => funcIndices.get(name)!),
    emitRhoAllocStringBody,
    emitRhoLiveObjectsBody,
    emitRhoRawAllocBody,
    emitRhoWeakDupBody,
    () => emitRhoWeakDropBody(module),
    emitRhoWeakNewBody,
    emitRhoWeakUpgradeBody,
    emitRhoStrEqBody,
    emitRhoStrEqBorrowBody,
    emitRhoStrLenBody,
    () => emitRhoArrayNewBody(WORD_SLOT),
    () => emitRhoArrayPushBody(WORD_SLOT),
    () => emitRhoArrayPopBody(WORD_SLOT),
    emitRhoBytesNewBody,
    () => emitRhoBytesPushBody(),
    () => emitRhoBytesGetBody(),
    () => emitRhoCollectionLenBody(),
    () => emitHashTableNewBody(false), // rho_map_new: { len, cap, data, used } + slot table
    () => emitRhoMapSetBody(WORD_SLOT),
    () => emitRhoMapGetBody(WORD_SLOT),
    () => emitRhoMapHasBody(false),
    () => emitRhoCollectionLenBody(),
    () => emitHashTableNewBody(false), // rho_set_new: same object layout as a map
    () => emitRhoSetAddBody(),
    () => emitRhoSetHasBody(),
    () => emitRhoCollectionLenBody(),
    emitRhoHashBody,
    () => emitRhoMapRemoveBody(false),
    () => emitRhoSetRemoveBody(),
    () => emitHashTableSnapshotBody(true, WORD_SLOT, false, rt(FN_RHO_ARRAY_NEW), rt(FN_RHO_ARRAY_PUSH)), // rho_set_elems: the element rides the key field
    () => emitHashTableSnapshotBody(true, WORD_SLOT, false, rt(FN_RHO_ARRAY_NEW), rt(FN_RHO_ARRAY_PUSH)), // rho_map_keys
    () => emitHashTableSnapshotBody(false, WORD_SLOT, false, rt(FN_RHO_ARRAY_NEW), rt(FN_RHO_ARRAY_PUSH)), // rho_map_values
    emitRhoDropPushBody,
    () => emitRhoDropChildBody(moduleHasDropHooks(module)),
    emitRhoBytesEqBorrowBody,
    // The trap writer: an unwind build's body is the tag throw (the record
    // write moved to the boundary's catch); every other build keeps the
    // record-then-trap shape, byte for byte.
    () => emitRhoTrapBody((name) => funcIndices.get(name)!, hookFireName, trapTagEmit >= 0 ? trapTagEmit : undefined),
    () => emitRhoBytesGetBody(true, false),
    () => emitRhoAbiAllocBody((name) => funcIndices.get(name)!),
    () => emitRhoFillNewBody(4, true, 4), // __rho_array_fill_new (word slots)
    () => emitRhoFillNewBody(8, true, 4), // __rho_array_fill_new8 (i64/f64 slots)
    () => emitRhoFillNewBody(1, true, 4), // __rho_array_fill_new1 (byte slots)
    () => emitRhoFillNewBody(1, false, 8), // __rho_bytes_fill_new (Bytes: cap starts 8)
    () => emitRhoBytesSetBody(),
    () => emitRhoBytesSetBody(true, false),
    emitRhoBytesNewCapBody,
    // The shared class math: the ladder and its inverse, as tiny one-param
    // helpers (the param doubles as the scratch local).
    emitRhoClassSizeBody,
    emitRhoClassIndexBody,
    () => emitRhoAbiAllocObjBody((name) => funcIndices.get(name)!),
    emitRhoBytesCopyBody,
    emitRhoBytesFillBody,
    () => emitRhoArrayNewCapBody(WORD_SLOT),
    () => emitHashTableNewCapBody(false), // rho_map_new_cap: hint-sized slot table
    () => emitHashTableNewCapBody(false), // rho_set_new_cap: same object layout as a map
    emitRhoBytesCmpBorrowBody,
    () => emitRhoFillValBody(WORD_SLOT), // rho_array_fill_val (word slots)
    emitRhoFillValHeapBody, // rho_array_fill_val_h (heap-typed word-slot fills)
    emitRhoTracePushBody, // __rho_trace_push (the debug build's shadow stack)
    // The alloc-log side table (see the section comment above the emitters).
    emitRhoAllocLogPutBody,
    emitRhoAllocLogRemoveBody,
    // The composite-key operations (see the section comment above the
    // emitters). The eq dispatch's type interns at body-build time — the
    // type section serializes after every body, so the index is stable —
    // and the value width picks each map twin's body exactly like the
    // scalar family's.
    () => emitCompositeMapSetBody(WORD_SLOT, () => compositeEqCallType(types)),
    () => emitCompositeMapSetBody(WIDE_SLOT, () => compositeEqCallType(types)),
    () => emitCompositeMapSetBody(F64_SLOT, () => compositeEqCallType(types)),
    () => emitCompositeMapGetBody(WORD_SLOT, () => compositeEqCallType(types)),
    () => emitCompositeMapGetBody(WIDE_SLOT, () => compositeEqCallType(types)),
    () => emitCompositeMapGetBody(F64_SLOT, () => compositeEqCallType(types)),
    () => emitCompositeMapHasBody(false, () => compositeEqCallType(types)),
    () => emitCompositeMapHasBody(true, () => compositeEqCallType(types)),
    () => emitCompositeRemoveBody(false, () => compositeEqCallType(types), 4),
    () => emitCompositeRemoveBody(true, () => compositeEqCallType(types), 4),
    () => emitCompositeSetAddBody(() => compositeEqCallType(types)),
    () => emitCompositeMapHasBody(false, () => compositeEqCallType(types)), // rho_set_has_c
    () => emitCompositeRemoveBody(false, () => compositeEqCallType(types), null), // rho_set_remove_c
    // The composite-key lookup's INLINE Option flavors (see the body's
    // comment): the result Option type is an inline enum, so the found /
    // not-found answer lands as the flat (tag, value) pair.
    () => emitCompositeMapGetInlineBody(WORD_SLOT, () => compositeEqCallType(types)),
    () => emitCompositeMapGetInlineBody(WIDE_SLOT, () => compositeEqCallType(types)),
    () => emitCompositeMapGetInlineBody(F64_SLOT, () => compositeEqCallType(types)),
    // The cycle registry's collector (see the registry section). The hook
    // type — `(i32) -> ()` for the record-driven call_indirect — interns at
    // body-build time (the type section serializes after every body).
    emitGcPushBody,
    emitGcPopBody,
    emitGcTrailerBody,
    () => emitGcWalkBody(module),
    emitGcDisposeOneBody,
    // The collect carries the hook type now: pass 5a runs every gray
    // member's Drop hook straight off the registry walk, before disposal
    // frees the first block (see the pass comment in the body).
    () => emitGcCollectBody(() => types.intern([I], [])),
    () => emitGcResetBody(() => types.intern([I], [])),
    emitGcChildBody,
    // The trap law's leak answer (ordinal 86, appended with its def and deps
    // rows so nothing shifts).
    emitRhoTrapLeakedBody,
    // The memory statistics: the two counting helpers, then the six
    // specification exports (order-matched with the runtimeDefs entries
    // above).
    emitRhoStatsAllocBody,
    emitRhoStatsFreeBody,
    emitRhoStatsAllocsBody,
    emitRhoStatsFreesBody,
    emitRhoStatsLiveBytesBody,
    emitRhoStatsHighWaterBody,
    emitRhoStatsPagesBody,
    emitRhoStatsHistBody,
    // The trap record's read side (ordinal 95, order-matched with the
    // runtimeDefs entry above): the specification export `rho_trap(ptr,
    // cap) -> len` every module carries.
    emitRhoTrapReadBody,
    // The panic hook's pair (ordinals 96/97). The trap body's variant
    // reads the fire function's index through the same lazy resolver the
    // boundary allocators use — the IR functions' indices exist by the time
    // bodies build, and a module without a registration never emits the
    // variant (the old body's bytes, unchanged).
    () => emitRhoPanicHookSetBody((name) => funcIndices.get(name)!),
    () => emitRhoPanicDispatchBody(() => types.intern([I, I], [])),
    // The table doors (ordinals 98/99, appended so the existing ordinals
    // never move): the boundary map/set parameter builders — the fresh-table
    // door hands `rho_map_new` through its tag guard, the insert door
    // dispatches to the borrowed insert family the door's own seed pulled
    // in (see the table scan in emitWasm). The demand-family indices resolve
    // through the same lazy map every boundary body reads.
    () => emitRhoAbiTableNewBody((name) => funcIndices.get(name)!),
    () => emitRhoAbiTableInsertBody((name) => funcIndices.get(name)!),
    // The closures-out slice (ordinals 100..102, order-matched with the
    // runtimeDefs entries above): the keep-alive, the release door, and the
    // invoke dispatch (its one uniform call_indirect type interned at body
    // build time, like the gc collector's hook type).
    () => emitClosureRegisterBody((name) => funcIndices.get(name)!),
    () => emitJsReleaseBody((name) => funcIndices.get(name)!),
    () => emitRhoInvokeBody((params, results) => types.intern(params, results)),
    // The handles' release (ordinal 103, order-matched with the defs row):
    // the id crosses to the host, the answer (the table's live entries)
    // drops — the walk ignores it.
    () => emitHandleDropBody((name) => funcIndices.get(name)!),
    // The component face (ordinals 104..110, order-matched with the
    // runtimeDefs entries above): the canonical ABI's allocator, the raw
    // memcpy, and the four from-raw array builders plus the Bytes twin
    // (componentruntime.ts carries the bodies).
    () => emitRhoCabiReallocBody(),
    () => emitRhoRawMemcpyBody(),
    () => emitRhoBytesFromRawBody(),
    () => emitRhoBytesArrayFromRawBody(),
    () => emitRhoWordArrayFromRawBody(),
    () => emitRhoWideArrayFromRawBody(),
    () => emitRhoF64ArrayFromRawBody(),
    // The async completion registry (ordinals 111/112, order-matched with
    // the runtimeDefs entries above).
    emitAsyncPushBody,
    emitAsyncTakeBody,
    // The word/wide-slot bulk copies and the no-fill construction
    // allocation (ordinals 113..117, order-matched with the runtimeDefs
    // entries above).
    () => emitRhoWordsCopyBody(false), // __rho_words_copy (word slots)
    () => emitRhoWordsCopyBody(true), // __rho_wides_copy (i64/f64 slots)
    () => emitRhoArrayAllocNewBody(4), // __rho_array_alloc_new (word slots)
    () => emitRhoArrayAllocNewBody(8), // __rho_array_alloc_new8 (i64/f64 slots)
    () => emitRhoArrayAllocNewBody(1), // __rho_array_alloc_new1 (byte slots)
    // The niche weak-upgrade twin (ordinal 118, order-matched with the
    // runtimeDefs entry above).
    emitRhoWeakUpgradeNicheBody,
  ];
  return fixedBodyEmitters;
}

/**
 * Call graph of the fixed runtime helpers, keyed by the `FN_*` ordinal order
 * of `runtimeDefs`: each entry lists the fixed helpers that helper's body
 * calls. Demand-driven inclusion closes over this table, so a module carries
 * only the helpers its program (or an included helper) can reach. The table
 * is the only hand-maintained part of the scheme, and the emitter validates
 * every included body against it before assembly (see the scan below), so a
 * body that gains a call without the table gaining an edge fails loudly at
 * compile time instead of producing a broken module.
 */
/**
 * The six statistics getters' registry names, in their definition order:
 * emitWasm seeds every one into the always-included set (the specification
 * exports every module carries) and the export surface skips them as
 * already-listed rows — both read this list, so the names spell once.
 */
export const STATS_EXPORT_NAMES: ReadonlyArray<string> = [
  "__rho_stats_allocs",
  "__rho_stats_frees",
  "__rho_stats_live_bytes",
  "__rho_stats_high_water",
  "__rho_stats_pages",
  "__rho_stats_hist",
];

/**
 * The fixed helpers whose bodies carry a bump path — an allocation grow that
 * can be refused: the two allocators, the disposal walk's stack push, the
 * debug trace stack's push, the alloc-log table's growth, the gc work stack's
 * push and the stats region's first-call reservation. The refused-grow report
 * travels with the OOM mode, and both spellings read this one list: in trap
 * mode the report is `__rho_trap` (an inclusion edge the fixed graph closure
 * adds for exactly these ordinals), in hook mode it is the imported
 * `rho.oom` (the import joins the module whenever any of these helpers is
 * included). One list, so a helper that gains a bump path joins both modes'
 * coverage at once and neither mode can drift from the other.
 */
export const BUMP_PATH_ORDS: ReadonlyArray<number> = [
  FN_RHO_ALLOC,
  FN_RHO_RAW_ALLOC,
  FN_RHO_DROP_PUSH,
  FN_RHO_TRACE_PUSH,
  FN_RHO_ALLOCLOG_PUT,
  FN_RHO_GC_PUSH,
  FN_RHO_STATS_ALLOC,
];

export const RUNTIME_DEPS: number[][] = [
  /* 0 rho_alloc */ [48, 87], // + __rho_class_size: the bump path's class size; + __rho_stats_alloc: the counting tail
  /* 1 rho_dup */ [],
  /* 2 rho_drop */ [35, 36, 49, 88], // + rho_weak_drop (7) when the module has weak slots; the walk's struct branches also call kept user drop hooks (`impl Drop`) — outside this fixed-helper model, validated against the kept-hook set after assembly
  /* 3 rho_alloc_string */ [0],
  /* 4 __rho_live_objects */ [],
  /* 5 rho_raw_alloc */ [48],
  /* 6 rho_weak_dup */ [],
  /* 7 rho_weak_drop */ [49, 88], // its recycle push classifies through __rho_class_index; the retirement counts through __rho_stats_free
  /* 8 rho_weak_new */ [6, 2],
  /* 9 rho_weak_upgrade */ [0, 1, 7],
  /* 10 rho_str_eq */ [11, 2],
  /* 11 rho_str_eq_borrow */ [],
  /* 12 rho_str_len */ [2],
  /* 13 rho_array_new */ [0, 5],
  /* 14 rho_array_push */ [2, 5, 48, 49], // the old buffer's realloc push classifies; the growth fills the class (the cap-fill law reads class_size)
  /* 15 rho_array_pop */ [2, 38], // + __rho_trap (the empty-pop bounds check)
  /* 16 rho_bytes_new */ [0, 5],
  /* 17 rho_bytes_push */ [2, 5, 48, 49], // same realloc push law as array_push, class fill included
  /* 18 rho_bytes_get */ [2, 38],
  /* 19 rho_bytes_len */ [2],
  /* 20 rho_map_new */ [0, 5],
  /* 21 rho_map_set */ [2, 29, 5, 11, 37, 49], // the growth step pushes the old table
  /* 22 rho_map_get */ [0, 2, 1, 29, 11, 37],
  /* 23 rho_map_has */ [2, 29, 11, 37],
  /* 24 rho_map_len */ [2],
  /* 25 rho_set_new */ [0, 5],
  /* 26 rho_set_add */ [2, 29, 5, 11, 37, 49], // same growth law as map_set
  /* 27 rho_set_has */ [2, 29, 11, 37],
  /* 28 rho_set_len */ [2],
  /* 29 rho_hash */ [],
  /* 30 rho_map_remove */ [2, 29, 11, 37],
  /* 31 rho_set_remove */ [2, 29, 11, 0, 37],
  /* 32 rho_set_elems */ [13, 14, 2, 1],
  /* 33 rho_map_keys */ [13, 14, 2, 1],
  /* 34 rho_map_values */ [13, 14, 2, 1],
  /* 35 __rho_drop_push */ [],
  /* 36 __rho_drop_child */ [35],
  /* 37 rho_bytes_eq_borrow */ [],
  /* 38 __rho_trap */ [],
  /* 39 rho_bytes_get_unchecked */ [2],
  /* 40 rho_abi_alloc */ [0, 5], // the ordinary allocator + the raw buffers
  /* 41-44 fill_new */ [0, 5],
  [0, 5],
  [0, 5],
  [0, 5],
  /* 45 rho_bytes_set */ [2, 38], // the receiver's release + the bounds trap
  /* 46 rho_bytes_set_unchecked */ [2],
  /* 47 rho_bytes_new_cap */ [0, 5],
  /* 48 __rho_class_size */ [],
  /* 49 __rho_class_index */ [],
  /* 50 rho_abi_alloc_obj */ [0], // the ordinary allocator alone
  /* 51 __rho_bytes_copy */ [], // pure bulk-memory moves, calls nothing
  /* 52 __rho_bytes_fill */ [],
  /* 53 rho_array_new_cap */ [0, 5],
  /* 54 rho_map_new_cap */ [0, 5],
  /* 55 rho_set_new_cap */ [0, 5],
  /* 56 rho_bytes_cmp_borrow */ [], // pure buffer reads, calls nothing
  /* 57 rho_array_fill_val */ [0, 5],
  /* 58 rho_array_fill_val_h */ [0, 5, 1, 2], // + rho_dup (slots past 0) and rho_drop (the zero-length transfer)
  /* 59 __rho_trace_push */ [], // the bump path reports OOM through __rho_trap in trap mode (added below)
  /* 60 __rho_alloclog_put */ [], // its bump path adds __rho_trap in trap OOM mode (see fixedDeps)
  /* 61 __rho_alloclog_remove */ [], // pure table writes, calls nothing
  /* 62 rho_map_set_c */ [1, 2, 5, 49], // dup/drop of the key copies, the growth step's raw alloc + free-list class
  /* 63 rho_map_set8_c */ [1, 2, 5, 49],
  /* 64 rho_map_set8f_c */ [1, 2, 5, 49],
  /* 65 rho_map_get_c */ [0, 1, 2], // the Option's alloc, the heap-value dup, the key/receiver drops
  /* 66 rho_map_get8_c */ [0, 1, 2],
  /* 67 rho_map_get8f_c */ [0, 1, 2],
  /* 68 rho_map_has_c */ [1, 2],
  /* 69 rho_map_has8_c */ [1, 2],
  /* 70 rho_map_remove_c */ [1, 2],
  /* 71 rho_map_remove8_c */ [1, 2],
  /* 72 rho_set_add_c */ [1, 2, 5, 49],
  /* 73 rho_set_has_c */ [1, 2],
  /* 74 rho_set_remove_c */ [1, 2],
  /* 75 rho_map_get_co */ [1, 2], // the key/receiver drops and the closure tail; no alloc, no dup
  /* 76 rho_map_get8_co */ [1, 2],
  /* 77 rho_map_get8f_co */ [1, 2],
  /* 78 __rho_gc_push */ [], // its bump path adds __rho_trap in trap OOM mode (see fixedDeps)
  /* 79 __rho_gc_pop */ [],
  /* 80 __rho_gc_trailer */ [48, 49], // the class-end law: base + 8 through the class ladder
  /* 81 __rho_gc_walk */ [78, 85, 49], // children queue through the scratch stack; per-child mode in __rho_gc_child; dispose mode's buffer pushes classify
  /* 82 __rho_gc_dispose_one */ [80, 81, 49, 88], // trailer, children walk, free-list classification (+ the alloc-log remove when both features ride one build, added below)
  /* 83 rho_gc_collect */ [79, 80, 81, 82],
  /* 84 rho_abi_reset */ [80],
  /* 85 __rho_gc_child */ [78],
  /* 86 __rho_trap_leaked */ [], // reads a global and the entry word; calls nothing
  /* 87 __rho_stats_alloc */ [], // reserves the region on the first call (its bump path adds __rho_trap in trap OOM mode, like every bump reservation — see fixedDeps)
  /* 88 __rho_stats_free */ [48, 49], // the class ladder recovers the stated size's class and capacity
  /* 89 __rho_stats_allocs */ [],
  /* 90 __rho_stats_frees */ [],
  /* 91 __rho_stats_live_bytes */ [],
  /* 92 __rho_stats_high_water */ [],
  /* 93 __rho_stats_pages */ [],
  /* 94 __rho_stats_hist */ [],
  /* 95 rho_trap */ [], // reads the fixed trap record and the caller's buffer; calls nothing
  /* 96 __rho_panic_hook_set */ [2], // the previous registration's release walks its captures
  /* 97 __rho_panic_dispatch */ [], // one header load and the indirect dispatch, calls no fixed helper
  /* 98 rho_abi_table_new */ [20, 38], // rho_map_new (and the wide twin through its own seed) hands through; the tag guard reports through __rho_trap
  /* 99 rho_abi_table_insert */ [38], // the tag guard reports through __rho_trap; the borrowed insert family rides its own seed's calls chains
  /* 100 __rho_closure_register */ [1, 5], // rho_dup (the table's reference) + rho_raw_alloc (the block's growth)
  /* 101 rho_js_release */ [2], // rho_drop: the released row's reference dies through the ordinary walk
  /* 102 rho_invoke */ [], // one call_indirect: the thunk's own body serves every dependency
  /* 103 __rho_handle_drop */ [], // the `rho.js_release` import call — outside the fixed-helper model, validated as an import
  /* 104 rho_cabi_realloc */ [5, 49], // rho_raw_alloc: the fresh block; the free push classifies through __rho_class_index
  /* 105 __rho_raw_memcpy */ [], // memory.copy and the byte loop; calls no fixed helper
  /* 106 __rho_bytes_from_raw */ [0, 5], // rho_alloc (the object shell) + rho_raw_alloc (the byte buffer)
  /* 107 __rho_bytes_array_from_raw */ [0, 5],
  /* 108 __rho_word_array_from_raw */ [0, 5],
  /* 109 __rho_wide_array_from_raw */ [0, 5],
  /* 110 __rho_f64_array_from_raw */ [0, 5],
  /* 111 __rho_async_push */ [5], // the first push reserves the registry block (rho_raw_alloc), each doubling reserves the next
  /* 112 __rho_async_take */ [], // two cell loads, one slot read/clear; calls nothing
  /* 113 __rho_words_copy */ [], // pure bulk-memory moves, calls nothing
  /* 114 __rho_wides_copy */ [],
  /* 115 __rho_array_alloc_new */ [0, 5], // rho_alloc (the object shell) + rho_raw_alloc (the data buffer)
  /* 116 __rho_array_alloc_new8 */ [0, 5],
  /* 117 __rho_array_alloc_new1 */ [0, 5],
  /* 118 rho_weak_upgrade_niche */ [1, 7], // the dup, and the argument's weak consumption
];

/** Does the module dispose weak-typed slots anywhere (struct fields, enum
 * variant slots, closure captures, mutable-capture cells)? The disposal walk
 * inside `rho_drop` references `rho_weak_drop` exactly then. */
