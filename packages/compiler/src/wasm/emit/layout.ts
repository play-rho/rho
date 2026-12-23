// The emitter's fixed linear-memory layout: global slots, the low-memory state cells, string/scratch/input regions, free lists, the cycle registry words and the hash-table object layout — moved verbatim from wasm/emit.ts.

import { ALLOC_LOG_STATE_ADDR, STATS_BASE_ADDR, TRAP_ENTRY_LIVE } from "../../ir.js";

/**
 * The memory-statistics base cell (`STATS_BASE_ADDR` in ir.ts): the u32
 * address of the bump-reserved statistics region, 0 = never reserved. The
 * counting sites (`rho_alloc`'s tail, the disposal walk's recycles) and the
 * specification exports read the region through it — the cell is
 * module-internal state, never a host-readable layout.
 */
export const STATS_BASE = STATS_BASE_ADDR;

// Fixed global indices
export const GLOBAL_HEAP_PTR = 0;
export const GLOBAL_LIVE_OBJECTS = 1;
/**
 * Source offset of the access helper call currently in flight, staged by the
 * caller (`i32.const offset; global.set`) before any direct call to a checked
 * element-access helper — the helpers' own bodies cannot know the call site,
 * so the cold trap path reads the global to fill the record's offset field.
 * Inlined access sites pass their offset as a `__rho_trap` argument instead
 * and never touch this global. Write-on-every-checked-helper-call, read
 * only on the trap path.
 */
export const GLOBAL_TRAP_OFFSET = 2;
/**
 * The stack-bytes counter (present only when the stack-budget check is on —
 * see `EmitOptions.stackBudget`): every function prologue charges its
 * `frameBytes`, every return path discharges the same, and the prologue's
 * compare traps with kind 4 when the total would pass the budget. `main` and
 * every `pub fn` export reset it to 0 at entry, so a trapped (unwound,
 * never-discharged) call cannot poison the next host entry. Global index 3,
 * after g_trap_offset.
 */
export const GLOBAL_STACK_BYTES = 3;

/**
 * The default stack budget (`EmitOptions.stackBudget`'s default): 512 KiB,
 * the smallest native wasm stack across the engines this toolchain targets —
 * wasmtime's 512 KiB fiber stack is the floor, V8's and JavaScriptCore's
 * default stacks sit near 1 MiB — shipped as that measured floor with the
 * check's fixed per-frame overhead holding the margin (see
 * `FRAME_FIXED_OVERHEAD_BYTES`). A build can raise or lower it through the
 * option; 0 (the CLI's spelling) disables the check entirely.
 */
export const DEFAULT_STACK_BUDGET = 524288;

/**
 * The fixed per-frame overhead the budget check charges on top of a
 * function's own slots and peak operand-stack depth. It stands in for the
 * engine's native per-frame cost — return address, saved registers, frame
 * setup and engine bookkeeping — which no portable formula reaches. The
 * calibration point is the measurement `EmitOptions.stackBudget`'s docs
 * cite: Node's wasm stack fits roughly 1,900 ten-local frames, about 531
 * bytes per frame, of which the ten slots are under 100 bytes — so ~440
 * bytes of that frame is engine overhead. Charging 448 makes the counted
 * frame track the engine's real frame on V8 and stay well above wasmtime's
 * leaner frames, which is what keeps rho's record (not the engine's raw
 * overflow) the first failure a runaway recursion produces, on every engine
 * this toolchain targets.
 */
export const FRAME_FIXED_OVERHEAD_BYTES = 448;

export const FREE_HEADS = 3712;
export const FREE_LIST_CLASSES = 32;

/**
 * The threads build's shared region (`[build].features = ["threads"]`): a
 * fixed-size, zero-initialized, immortal block of linear memory reserved
 * between the static data and the bump heap, 8-aligned like every region
 * below heapStart. THE THREADS DESIGN LAW puts it here: rho heap objects
 * (strings, structs, closures) are single-threaded — their RC headers are
 * plain words no second thread may touch — so the only bytes that ever
 * cross threads are the RAW scalars a program places in this region through
 * std/atomic's primitives. Nothing the allocator hands out can ever overlap
 * it (the heap starts above it) and nothing frees it (it lives as long as
 * the module), so an address taken once stays valid for the module's whole
 * life, on every instance sharing the memory.
 *
 * The emitter exposes the base through the `rho_atomic_region_base` inline
 * (an `i32.const` of the reserved address); std/atomic's `regionBase()`
 * wraps it. 4 KiB is the phase-1 size — an address space the deterministic
 * proofs and the follow-up lanes' coordination cells fit in with room to
 * spare — and the DEFAULT: a build whose chunks or cells outgrow it spells
 * `EmitOptions.sharedRegionBytes` (the manifest's `shared-region-bytes`)
 * and this constant answers nothing but the unspelled shape.
 */
export const SHARED_REGION_BYTES = 4096;

/**
 * The shared memory's default maximum (`emitWasm`'s threads builds): 256
 * pages (16 MiB) or the initial size, whichever is larger, when neither
 * `[build].max-pages` nor fixed-size mode spelled one. The threads
 * proposal requires every shared memory to declare a maximum — it is the
 * number the importing host creates the `WebAssembly.Memory` with — and
 * this is the documented grow ceiling a plain threads build gets. An
 * explicit max-pages raises it; the ceiling is opt-in territory (the
 * whole tier is), so the default build's unlimited-grow law is untouched.
 */
export const THREADS_DEFAULT_MAX_PAGES = 256;

export const DROP_STACK_BASE = 3864;
export const DROP_STACK_TOP = 3868;
export const DROP_STACK_CAP = 3872;
/** Entries of the first drop-stack reservation (later steps double it). */
export const DROP_STACK_INIT_CAP = 64;

/**
 * The unwind build's entry-save word (item 129): every instance entry's
 * prologue stores `g_stack` here BEFORE its reset, and the entry's boundary
 * landing restores the counter from it (`emitUnwindWrapper`'s landings, see
 * fe-unwind.ts). The restored value is the counter the entry's prologue
 * FOUND — not 0 — because the surviving caller frames still count on their
 * own charges: a host shim that recovers a re-entrant export's trap lets
 * that caller finish, and its exit discharge must subtract from a counter
 * that still holds the charge. One word suffices although entries nest:
 * each entry overwrites it at its prologue, and the only reader is the
 * dying entry's own boundary — a survivor that traps later reads the word
 * its own prologue wrote. Free cell: the hole between the entry-live count
 * (3888) and the source name (3904).
 */
export const ENTRY_SAVED_STACK = 3892;

// TRAP_ENTRY_LIVE (3888, from ir.ts): the trap law's entry word — the
// live-object count the most recent crossing of an export entry recorded.
// `main` and every `pub fn` export store `g_live_objects` there in their
// prologues (see FuncEmitter's recordsEntryLive), so after a trap the
// difference `g_live_objects - *(this word)` is exactly what the trapped
// call allocated and left alive: the leak the specification export
// `__rho_trap_leaked()` answers (see `emitRhoTrapLeakedBody`). A host reads
// the word directly, like the trap record.

/**
 * Alloc-log state cells (ALLOC_LOG_STATE_ADDR in ir.ts, the scratch window
 * beside the panic hook's cells): the leak-report side table's base address
 * in the heap (0 = never reserved), its entry capacity (a power of two), the
 * live entry count, and the tombstone count. The entries live in a
 * bump-reserved heap region that grows by doubling — see
 * `emitRhoAllocLogPutBody` for the full law. Everything here is written only
 * by a module built with `EmitOptions.allocLog`; a release build leaves the
 * cells zeroed and the host reads "no log".
 */
export const ALLOC_LOG_BASE = ALLOC_LOG_STATE_ADDR;
export const ALLOC_LOG_CAP = ALLOC_LOG_STATE_ADDR + 4;
export const ALLOC_LOG_USED = ALLOC_LOG_STATE_ADDR + 8;
export const ALLOC_LOG_TOMB = ALLOC_LOG_STATE_ADDR + 12;
/** Entries of the first alloc-log table reservation (later steps double it). */
export const ALLOC_LOG_INIT_CAP = 64;
/** An entry's ptr word marking a tombstone (0 marks an empty slot). */
export const ALLOC_LOG_TOMBSTONE = -1;
/** Grow the table when used + tombstones would pass this share of capacity. */
export const ALLOC_LOG_MAX_LOAD_NUM = 3;
export const ALLOC_LOG_MAX_LOAD_DEN = 4;

/**
 * Base of the bump heap for the module currently being emitted (heapStart).
 * Everything below it is runtime memory — the scratch cells and the static
 * string pool with its immortal literals. The RC bookkeeping range-checks a
 * pointer against this constant in one compare: a pointer below the base
 * (including null) is not a counted heap object, so dup/drop are no-ops on
 * immortals and g_live_objects never counts them. `emitWasm` sets it before
 * emitting bodies; it runs to completion before another emit starts.
 */

// ---------------------------------------------------------------------------
// The cycle registry (`EmitOptions.cycleCollector` / `heapReset`).
//
// A gc build (`gcEmit` = either flag) grows every `rho_alloc` block by eight
// bytes — THE TRAILER — and places it at the END OF THE BLOCK'S SIZE CLASS:
//
//   classEnd - 8  gc_next: the registry link (the head lives in the
//                 g_gc_head global; 0 terminates)
//   classEnd - 4  gc_state: the mark/state word (see the encodings below)
//
// `classEnd` is the capacity the allocator reserved: the size class of
// `align8(logicalSize) + 8` (`__rho_class_size` of `__rho_class_index`),
// or the exact grown request when the class ladder runs out (oversized
// blocks carry no slack, so their class end IS their request's end). The
// allocation request itself grows to `align8(size) + 8`; the +8 is the
// stated opt-in cost per object, and the slack between the request and the
// class capacity — which a plain build also bumps through — is where the
// trailer usually sits. Every offset the module already carries (the RC
// header, the type tag, every field) keeps its value.
//
// THE CLASS-END LAW is what makes the trailer's offset a pure function of
// the block's class: every reuse of the block reads and writes the SAME two
// words, whatever logical size each request carried. That stability is the
// registry's correctness condition — the state word is EVIDENCE a reused
// block carries across its free-list round trip (see the reuse law below) —
// and it is why `__rho_gc_trailer` runs the class ladder instead of reading
// the shape record's size alone.
//
// The state word's encodings:
//   -1 (0xffffffff)  DEAD — the object left the strong graph (its death walk
//                    ran, or the collector disposed it). The registry entry
//                    is STALE but still linked; the next `rho_gc_collect`
//                    unlinks it (and marks it UNLINKED, so a later reuse
//                    re-links), and `rho_abi_reset` marks it UNLINKED without
//                    running its Drop hook again. A dead block on the object
//                    free list is DEAD.
//   -2 (0xfffffffe)  UNLINKED — a collector pass removed the entry from the
//                    list (or a reset rewrote it); the block is not in the
//                    registry. A reuse must LINK FRESH.
//    1                LIVE — the block is registered and, between collects,
//                    freshly allocated or resumed. DURING a collect the value
//                    keeps an object a Drop hook allocates out of the current
//                    trial-deletion graph (its color bits read BLACK, so the
//                    garbage passes skip it).
//    (buffered << 2) | color   the collector's own encoding while a
//                    `rho_gc_collect` runs: `buffered` is the Bacon–Rajan
//                    count (strong_rc minus internal references — the
//                    external reference count), `color` is 0 WHITE
//                    (unvisited), 1 BLACK (rooted/live/disposed-out) and
//                    2 GRAY (visited garbage, pending disposal). Counts past
//                    2^29 would reach the color bits; an i32 reference count
//                    that large has broken RC bookkeeping long before, so the
//                    encoding leans on the same practical bound.
//
// THE REUSE LAW (why the states are three, not two): a freed object block
// stays linked in the registry — unlinking eagerly would walk the list per
// death — so the registry holds DEAD entries until the next collect folds
// them out. When `rho_alloc` pops such a block, the stale entry is still
// linked, and re-linking at the head would reach the block twice and loop
// the walks. Instead the pop READS the state word (preserved: the gc zero
// range stops eight bytes short of the class end) and decides:
//   DEAD    — the block is still in the list at its old position: RESUME it
//             there (state := LIVE; the link word and the head are untouched;
//             the block appears exactly once, at its old place).
//   UNLINKED or zero (virgin memory) — the block is out of the list: LINK
//             FRESH at the head.
// Each node then has exactly one in-edge for its whole life (a push gives
// the old head its new in-edge; an unlink rewires the one predecessor; a
// fresh link happens only for a block whose in-edge died with its unlink),
// so every walk from the head visits each registered block exactly once and
// terminates. The order is no longer pure allocation order — a resumed block
// sits where it first linked — but it stays deterministic, which is what the
// collector's answer needs.
//
// THE OBJECT/RAW SPLIT (see the FREE_HEADS comment): object blocks recycle
// through the reserved region's table, raw collection buffers through the
// gc build's static `gcRawHeads` table. A block never changes teams, so a
// registry entry can never point into memory a raw buffer now owns.
//
// THE SHAPE TABLE rides the static data above the string pool: one directory
// word per runtime type tag (up to the module's highest) pointing at a
// record. A record is u32 words:
//
//   +0 sizeAligned: align8 of the logical size — the trailer base offset;
//      0 spells the one dynamic law (a string: align8(20 + masked capacity))
//   +1 hook: the absolute wasm index of the struct's kept `impl Drop` hook,
//      0 = none (only user structs can carry one)
//   +2 kind: 0 plain (struct/cell/closure/tuple), 1 enum, 2 builtin
//   kind 0: +3 n, then n strong-field offsets (heap && !weak fields; weak
//           fields observe without keeping alive, so they are not edges)
//   kind 1: +3 v, then v word offsets from the record start to each
//           variant's block; a block is [n, offsets...] (the payload slots
//           of variant i, selected by the tag word's high half)
//   kind 2: builtins record their sizeAligned only (strings 0 = dynamic);
//           their child walks (array elements, hash-table live slots) are
//           inline in `__rho_gc_walk`, keyed by the well-known tags
//
// `sizeAligned` is the trailer law's BASE, not the trailer offset itself:
// `__rho_gc_trailer` adds the class ladder (base + 8 through
// `__rho_class_index`/`__rho_class_size`, exact when unclassified) exactly
// like the allocator and the death paths, so all three land on the same
// two words for every block of a class.
//
// The directory is TOTAL over the closed world of a module's tags: every tag
// the module can produce — builtins 0..10, user structs, tuples, cells,
// closure capture layouts (dyn boxes share a closure's id), enums — has a
// record, so a lookup never leaves the table.
//
// Registry law: link at allocation (fresh, or resumed in place for a block
// whose entry is still linked), mark DEAD at death (the disposal walk's end,
// where the block's class is known; weak-retained blocks die the same way —
// their entry goes stale at the strong death, and the later weak retirement
// needs no registry write), lazily unlink at the next collect. The list
// stays O(live + dead-since-last-collect) across churn.
// ---------------------------------------------------------------------------

/** The registry trailer's two words: the link, then the mark/state word. */
export const GC_REG_BYTES = 8;
/** The state word's DEAD marker: a stale, still-linked registry entry. */
export const GC_STATE_DEAD = -1;
/** The state word's UNLINKED marker: the entry left the list; a reuse
 * links fresh (see the reuse law above). */
export const GC_STATE_UNLINKED = -2;
/** The state word's freshly-allocated marker (see the encodings above). */
export const GC_STATE_LIVE = 1;
/** Color bits of the collector's `(buffered << 2) | color` encoding. */
export const GC_COLOR_WHITE = 0;
export const GC_COLOR_BLACK = 1;
export const GC_COLOR_GRAY = 2;
/** Record kind codes (see the table layout above). */
export const GC_KIND_PLAIN = 0;
export const GC_KIND_ENUM = 1;
export const GC_KIND_BUILTIN = 2;
/** First work-stack reservation entry capacity (later steps double it). */
export const GC_WORK_INIT_CAP = 64;

/**
 * Whether the module currently being emitted carries the cycle registry
 * (`EmitOptions.cycleCollector` or `heapReset` — either flag links every
 * allocation, because the reset walks the same registry the collector
 * frees through): `rho_alloc` grows every object by the trailer, links it,
 * the death paths mark the state word DEAD, and the shape table rides the
 * static data. A build with neither flag emits none of it — byte-identical
 * to the plain shape. `emitWasm` sets it before emitting anything; it runs
 * to completion before another emit starts.
 */

// String payload, after the header and the type tag: length, capacity, the
// side-index pointer, then the UTF-8 bytes. The capacity word doubles as the
// carrier of the ASCII flag: bit 31 (STR_ASCII_FLAG) reads 1 exactly when the
// string's bytes are all below 0x80, which makes the character index equal
// the byte index and charAt / charsCount / chars skip the UTF-8 decode walk.
// The flag is part of the stored word, so every read of a string's capacity
// masks it (STR_CAP_MASK) and every construction site maintains it — an
// all-ASCII site stores it set, anything else leaves it clear (false is
// always sound; see each constructor below). A capacity of 2^31 or more
// cannot be allocated (the `STR_DATA + cap` request itself overflows the i32
// size), so bit 31 of the word is always the flag, never capacity data.
//
// The side-index slot (STR_IDX) is the constant-time character access's own
// word: when it holds 0 the string has no character index and a character
// read walks; when it holds a pointer, that pointer addresses the side index
// — word 0 carries the scalar count n, words 1..n the byte offset of each
// scalar (strictly increasing) — and a character read is one load plus one
// decode step. The index is a pure function of the immutable bytes, so the
// slot is a benign memoization: a retain shares the built index, an ASCII
// string never builds one (the byte index IS the character index), a heap
// non-ASCII string builds it at most once on its first indexed read (through
// `rho_str_index_build`), and every concatenation answers an unbuilt slot —
// the fresh block's zeroed slot, or the in-place growth's freed-and-cleared
// slot, because the appended bytes change every offset after the seam. A
// static literal that holds a non-ASCII scalar gets its index at build time
// as pool bytes (see `addString` and the datasection's patch), so nothing
// builds at run time for it. The buffer is a raw allocation
// (`rho_raw_alloc(align8(4 * (n + 1)))`, 4 bytes per scalar plus the count
// word) that the disposal walk returns when its string dies (see the string
// branch in drop.ts); a static literal's index lives in the immortal pool and
// needs no release. Every string form carries the slot — heap blocks and pool
// literals alike — so an accessor never wonders which shape it reads.
export const STR_LEN = 12;
export const STR_CAP = 16;
export const STR_IDX = 20;
export const STR_DATA = 24;
/** Bit 31 of the capacity word: the string's bytes are all ASCII. */
export const STR_ASCII_FLAG = -0x80000000;
/** The capacity bits under the flag: what `STR_CAP` stores as a size. */
export const STR_CAP_MASK = 0x7fffffff;

// Static pool objects (string literals) carry the strong-rc sentinel
// IMMORTAL_RC (0x7fffffff, see lower.ts) instead of a count: the RC
// bookkeeping treats them as immortal by address range (see
// emitNotHeapObject), so nothing ever frees one, in-place concat's
// `strong_rc == 1` test can never pick one, and g_live_objects never
// counts them.

// Scratch cells in the reserved low memory (below STRING_POOL_BASE), only live
// between a call into the module and the host call it makes.
export const SCRATCH_BASE = 32;
/** An iovec: pointer, then length. Used by fd_write and by fd_read refills. */
export const SCRATCH_IOV = SCRATCH_BASE;
/** Count fd_write reported writing, or fd_read reported reading. */
export const SCRATCH_NWRITTEN = SCRATCH_BASE + 8;
export const SCRATCH_BYTE = SCRATCH_BASE + 12;
/**
 * Eight bytes holding a raw (non-string) hash-table key while it is hashed.
 * Above the float formatter's bignum scratch, below the string pool; used only
 * inside a single hash-table runtime call, so it never clashes with printing.
 */
export const SCRATCH_KEY = 2048;
/**
 * Where the direct print helpers (`rho_print_i32` and friends) lay out their
 * bytes: up to 20 digits plus a sign for an i64, or 4 UTF-8 bytes for a char,
 * then the optional newline — one contiguous run for one fd_write. Above the
 * hash-table key staging, below the stdin queue state; used only between a
 * call into the module and the host call it makes, like the stdio scratch.
 */
export const SCRATCH_PRINT = 2056;

/**
 * The stdin queue: bytes fd_read delivered that read_line has not consumed
 * yet. Unlike the scratch cells above it, the queue persists across calls so
 * a chunk that spans several lines is buffered for later ones.
 *
 * It is a front-compacted buffer, not a ring: after every consumed line and
 * before every refill the remaining bytes move to the front, so the live
 * region is always [0, INPUT_LEN) and a scan is a plain forward walk. A line
 * longer than the buffer is spilled into a heap string and the reading
 * continues, so no line length is a hard limit. The full memory map lives in
 * ir.ts, on STRING_POOL_BASE.
 */
export const INPUT_LEN = 2560; /** u32: bytes in the buffer not consumed yet. */
export const INPUT_EOF = 2564; /** u32: 1 once fd_read reported end of input. */
export const INPUT_BUF = 2688; /** the buffered bytes themselves. */
/** Bytes a single fd_read refill may take; larger lines are spilled. */
export const INPUT_BUF_CAP = 1024;

// ---------------------------------------------------------------------------
// Hash-table object and slot layout (Maps and Sets).
//
// The map/set object payload (after the 8-byte RC header and type tag):
//   +12 len  u32 - live entries (tombstones excluded; what `len()` returns)
//   +16 cap  u32 - slot count, a power of two
//   +20 data u32 - pointer to the slot array
//   +24 used u32 - slots occupied by live entries or tombstones
//   +28 slot u32 - byte size of one slot: 16, or 24 for maps whose value is
//                  an i64 or f64 (the runtime's drop walk reads this, since
//                  the type tag only says which of key/value are heap, not the
//                  width)
//   +32 mod  u32 - modification counter (see HT_MOD)
//
// Each slot is 16 bytes so the 64-bit key can be loaded with one i64.load:
//   +0  ctrl u32 - 0 empty, 1 tombstone, otherwise the cached key hash (>= 2)
//   +4  key  i64 - low half at +4, high half at +8 (pointers ride the low half)
//   +12 val  u32 - map value; unused (0) for sets
//
// A map whose value is an i64 or f64 uses 24-byte slots with the value as a
// full 8-byte scalar at the same +12 (contiguous after the key, 4 mod 8 — unaligned
// like the key field, which every load already handles with align 3). Keeping
// +12 as the value offset in both layouts means only the slot STRIDE differs;
// every walker (probe, growth rehash, drop disposal, snapshots) selects the
// stride and keeps the field offsets fixed. Wide values are always scalar, so
// none of the value RC branches apply to them.
// ---------------------------------------------------------------------------

/** Object payload offsets shared by Map and Set objects. */
export const HT_LEN = 12;
export const HT_CAP = 16;
export const HT_DATA = 20;
export const HT_USED = 24;
/** Byte size of one hash-table slot, stored in the object at HT_SLOT_SIZE_FIELD. */
export const HT_SLOT_SIZE_FIELD = 28;
/**
 * Modification counter: every counted mutation (a map `set` of a NEW key, an
 * `add` of a NEW element, a removal of a present key) adds one. A `for` loop
 * over the table records the counter at entry and traps when a later check
 * reads a different value — the fail-fast Java rule (see
 * TRAP_KIND_MAP_MUTATED in ir.ts). An overwrite of an existing key (the slot
 * and its key are unchanged; only the value word moves), an add of an
 * existing element, a removal of an absent key and every read leave it
 * alone, so they never trip a loop.
 */
export const HT_MOD = 32;
/**
 * Pointer to the control-BYTE array, one byte per slot beside the slot
 * array: 0x00 = empty (a fresh array is zero-filled, so initialization is
 * free), HT_CTRL_TOMB (0x01) = tombstone, occupied = `HT_CTRL_OCC |
 * (hash >>> 25)` — the hash's top seven bits with the top bit forced set.
 * An occupied byte is then always 0x80..0xff, so it is never 0x00 and never
 * the tombstone's 0x01, and every probe step classifies its slot with one
 * byte load before any slot-array access.
 */
export const HT_CTRLS = 36;
/** Byte size of a Map/Set object (header + type tag + seven payload words). */
export const HT_OBJ_SIZE = 40;
/** Initial slot count and its byte size (16 bytes per slot). */
export const HT_INIT_CAP = 8;
/** Slot layout. */
export const HT_SLOT_SIZE = 16;
export const HT_SLOT_CTRL = 0;
export const HT_SLOT_KEY = 4;
export const HT_SLOT_VAL = 12;
/** Slot size when the map value is an 8-byte scalar (i64 or f64). */
export const HT_SLOT_SIZE8 = 24;
/** Control values below this are the empty/tombstone sentinels. */
export const HT_CTRL_LIVE = 2;
/** The control-byte marks: occupied bytes carry HT_CTRL_OCC | (hash >>> 25). */
export const HT_CTRL_OCC = 0x80;
export const HT_CTRL_TOMB = 0x01;
/** The free-list's minimum class: blocks below 16 bytes cannot be recycled. */
export const HT_GROUP = 16;
/**
 * Control-array length for a table of `cap` slots: `max(cap, 16)`. The
 * starter 8-slot table's array is 16 bytes so its stated class exists (an
 * 8-byte block could never be free-listed back); the pad bytes stay 0x00
 * (empty) forever and the walk never reads past `cap`.
 */
export function htCtrlBytes(cap: number): number {
  return cap < HT_GROUP ? HT_GROUP : cap;
}
/** Grow when (used + 1) * 4 > cap * HT_LOAD_NUM... i.e. used >= 0.75 * cap. */
export const HT_LOAD_FACTOR_NUM = 3;

// The boundary region (the closures-out slice): one fixed, zero-initialized,
// immortal block reserved below the heap start in a module whose surface
// carries an fn value (an extern parameter of fn type — the crossing that
// needs it). Three inhabitants, each at its fixed offset from the region
// base (`boundaryRegionEmit` in state.ts; emitWasm reserves the block by
// bumping the heap start, the same law the threads build's shared region
// lives by):
//
//   +0    .. +512  the INVOKE AREA — `rho_invoke`'s argument/answer buffer,
//                  packed per the fn-kind record's own offsets (abi.ts's
//                  `fnInvokeLayout`); a signature that does not fit refused
//                  at compile time (E0250's area clause).
//   +512   depth   the entry-context save stack's depth (u32): how many
//                  nested entries (host calls re-entering through
//                  `rho_invoke`) have saved the running context.
//   +516  ..+1028 the save stack: 64 entries of two words each — the saved
//                  `g_stack` and the saved `TRAP_ENTRY_LIVE` one nested
//                  entry restores on its return paths. A 65th nested entry
//                  traps with the kind-4 record naming the depth (the
//                  re-entrancy bound is part of the entry law).
//   +1028  regCap  the registration table's capacity (entries).
//   +1032  regLen  the registration table's live entries (closure pointers
//                  the module holds one strong reference each).
//   +1036  regData the registration table's block address (0 = never grown;
//                  the first registration raw-allocates it, growth moves it).
export const BOUNDARY_REGION_SIZE = 1040;
export const BOUNDARY_INVOKE_AREA = 0;
export const BOUNDARY_INVOKE_AREA_BYTES = 512;
export const BOUNDARY_SAVE_DEPTH = 512;
export const BOUNDARY_SAVE_STACK = 516;
export const BOUNDARY_SAVE_SLOTS = 64;
export const BOUNDARY_REG_CAP = 1028;
export const BOUNDARY_REG_LEN = 1032;
export const BOUNDARY_REG_DATA = 1036;
export const BOUNDARY_REG_INITIAL = 16;
