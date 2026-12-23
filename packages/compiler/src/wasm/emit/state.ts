// The emitter's module-level mutable state and index plumbing (fidx, rt, u32LebLength), moved verbatim from wasm/emit.ts. The trailing setters exist because ESM imports are read-only and the one writer, emitWasm, lives in module.ts; every other successor imports the variables directly.

import { DEFAULT_STACK_BUDGET } from "./layout.js";
import { DebugFrameInfo, IrFunc, IrInstr } from "../../ir.js";

/**
 * The stack-budget configuration of the module currently being emitted, read
 * by FuncEmitter's prologue/return lowering and by the code-section loop's
 * frame-size patching. `emitWasm` sets it before emitting anything; it runs
 * to completion before another emit starts.
 */
export let stackEmit: { on: boolean; budget: number } = { on: false, budget: DEFAULT_STACK_BUDGET };

/**
 * Whether the module currently being emitted carries the debug build's
 * shadow call stack (`EmitOptions.debug`): every IR-level call pushes one
 * entry — the caller's pool-interned name and the call-site offset — onto
 * the linear-memory shadow stack, and every return path pops the innermost
 * one. Release builds push nothing, include no helper and stay
 * byte-identical to the unchecked shape. Read by FuncEmitter's call/return
 * lowering and prologue reset; `emitWasm` sets it (with `traceNamesEmit`)
 * before emitting anything; it runs to completion before another emit
 * starts.
 */
export let traceEmit = false;
/**
 * The function-name map the shadow entries carry (the lowering's
 * `IrModule.traceNames`, debug builds only): function name -> the pool
 * address and byte length of its UTF-8 name bytes. FuncEmitter resolves its
 * own function's entry once per function.
 */
export let traceNamesEmit: Map<string, { ptr: number; len: number }> | undefined;
/**
 * The step hook's spill context (the instrumented `debug: "full"` build):
 * the frame shadow region's ABSOLUTE base address and the lowering's frames
 * by function name. FuncEmitter reads its own function's frame when it
 * meets a `debugStep`-stamped call: it spills the site's visible locals
 * into the frame's block, writes the (frame, stmt) header words and only
 * then emits the import call. Undefined on every build without step sites,
 * which keeps their call path (and bytes) exactly as before.
 */
export let debugStepEmit: { base: number; frames: Map<string, DebugFrameInfo> } | undefined;
/**
 * The coverage build's counter region base (`EmitOptions.coverage`): the
 * absolute linear-memory address of word 0, one i32 per statement slot.
 * FuncEmitter meets a `covSlot`-stamped call and expands it into that
 * slot's increment — three instructions, no import, no host callback.
 * Negative on every other build, which keeps their call path (and bytes)
 * exactly as before.
 */
export let covEmitBase = -1;

/**
 * Free-list head table: `FREE_LIST_CLASSES` words in the reserved runtime
 * region below the string pool (right after the stdin queue buffer). Class `i`
 * holds the LIFO list of free blocks whose capacity is the class size — the
 * fine band gives small requests 8-byte steps 16..56, 16-byte steps 64..128,
 * then 160/192/224, and powers of two 256 B..32 MiB above (see the allocator
 * comments below for the full class law). Both `rho_alloc` and `rho_raw_alloc`
 * recycle through this one table: a freed block's first word becomes the list
 * link, and allocation pops from the exact class of the (aligned) request,
 * zeroing the payload before reuse.
 *
 * A gc build (`EmitOptions.cycleCollector` / `heapReset`) splits the table in
 * two: the reserved region keeps the OBJECT blocks' heads, and a static region
 * of the same shape rides the module's own data (`gcRawHeads`, assigned in
 * `emitWasm`) holds the raw collection-buffer blocks'. The split keeps every
 * block on one team for its whole life, which is what the cycle registry's
 * reuse law needs: an object block's registry entry survives its death (the
 * entry goes stale, marked DEAD, until the next `rho_gc_collect` unlinks it),
 * so a raw reuse of the same block would leave the entry pointing into a
 * buffer whose trailer words are payload data — a later collect would read
 * that data as registry state and free, or corrupt, a live raw buffer. With
 * the split, an object pop always finds a block whose trailer law holds
 * (DEAD or UNLINKED from its previous life), and a raw pop never sees one.
 */

/** Raw blocks' free-list heads: `FREE_LIST_CLASSES` words in a gc build's
 * static data (0 in every other build, which keeps the shared table). */
export let gcRawHeads = -1;

/**
 * Drop-stack state cells in the reserved runtime region (inside the
 * trap-record reservation's tail, below the source-name slot): the stack's
 * base address in the heap (0 = never reserved), the live entry count, and
 * the reserved entry capacity. The entries themselves live in a bump-reserved
 * heap region that grows by doubling — see `emitRhoDropPushBody` for the full
 * law.
 */

export let heapBase = 0;

export let importedFuncs = 0;

/** Absolute function index of the defined function number `ord`. */
export function fidx(ord: number): number {
  return ord + importedFuncs;
}

/**
 * Absolute Wasm function index of the fixed runtime helper with ordinal `ord`
 * (the `FN_*` constants). Helpers are included on demand, so a helper's index
 * is its rank among the INCLUDED helpers, not its ordinal: `rtMap` is rebuilt
 * for every module before any final body is emitted. A negative entry means
 * the helper was left out of this module; reading one is an internal error,
 * and the emitter's validation pass (a scan of every included body) fails
 * first when a body still references an excluded helper.
 */
export const RUNTIME_DEF_COUNT = 103; // one entry per `runtimeDefs` entry (fixed runtime + the gc family + the memory statistics + the closures-out trio)
export let rtMap = new Int32Array(RUNTIME_DEF_COUNT).fill(-1);

/**
 * Grow `rtMap` past a hand-counted size: the def table is the truth, and a
 * slice that appends helpers (the closures-out trio did) must not depend on
 * the constant being re-counted — an out-of-bounds typed-array write is a
 * silent no-op, which would leave the new ordinals permanently "excluded".
 * The rebuild loop calls this with the def table's length before writing.
 */
export function ensureRtMap(length: number): void {
  if (length <= rtMap.length) return;
  const grown = new Int32Array(length + 16).fill(-1);
  grown.set(rtMap);
  rtMap = grown;
}

export function rt(ord: number): number {
  const idx = rtMap[ord];
  if (idx === undefined || idx < 0) {
    throw new Error(`internal: runtime helper ordinal ${ord} was excluded but is referenced`);
  }
  return idx;
}

/**
 * Byte length of `n`'s unsigned LEB128 encoding (n in 0..2^31). The build
 * report's per-function weight is the body's LEB size prefix plus the body
 * bytes — exactly what the code section spends on the entry — so the
 * prefix lengths and the section's own prefixes come from this one law.
 */
export function u32LebLength(n: number): number {
  let len = 1;
  while (n >= 0x80) {
    n >>>= 7;
    len += 1;
  }
  return len;
}

/**
 * Absolute indices of the imported functions; -1 when the module does not
 * import that function. `rho.oom` (hook mode with allocation reachable only)
 * comes first, then `fd_write`, then `fd_read`, then `proc_exit`, when
 * several are imported.
 */
export let fnRhoOom = -1;
export let fnFdWrite = -1;
export let fnFdRead = -1;
export let fnProcExit = -1;

/**
 * The OOM reporting mode and the fixed-memory switch of the module currently
 * being emitted, read by the allocator body emitters (the grow path is
 * shared by `rho_alloc` and `rho_raw_alloc`). `emitWasm` sets both before
 * emitting anything; it runs to completion before another emit starts.
 */
export let oomEmit: "trap" | "hook" = "trap";
export let fixedMemoryEmit = false;

/**
 * Whether the module currently being emitted carries the debug build's
 * integer overflow checks (`EmitOptions.debug`): a source-level `+`, `-` or
 * `*` on i32/i64 — the lowering stamps those sites with the operator's span
 * (`isOverflowCheckedBinop`) — runs its per-op overflow test on the wrapped
 * result and traps with kind 9 and the site offset. Release builds stamp
 * nothing, so the predicate can never fire and the emitted bytes are
 * identical to the unchecked shape. `emitWasm` sets this before emitting
 * anything; it runs to completion before another emit starts.
 */
export let overflowChecksEmit = false;

/**
 * Whether the module currently being emitted carries the alloc-log side
 * table (`EmitOptions.allocLog`): `rho_alloc` — whose site argument every
 * build already carries for the trap record — additionally writes (address,
 * tag, site) into the leak-report table, the disposal walk removes the
 * entry, and the two table helpers join the runtime. A build without the
 * flag emits none of the table — the allocation calls stay byte-identical
 * to the logged shape minus the put/remove tails. `emitWasm` sets this
 * before emitting anything; it runs to completion before another emit
 * starts.
 */
export let allocLogEmit = false;

/**
 * The module's drop hooks, keyed by struct type tag: the absolute Wasm
 * function index of each kept `impl Drop` hook (`StructDef.dropFunc`). The
 * disposal walk inside `rho_drop` dispatches on the tag and calls the hook
 * with the dying block before its fields are disposed — the one place a
 * runtime body names a user function. Empty for a module without drop
 * hooks, whose walk emits byte-identical to the pre-hook shape. `emitWasm`
 * sets this before any body generates; it runs to completion before another
 * emit starts.
 */
export let dropHookIndices = new Map<number, number>();

export let gcEmit = false;

/**
 * Whether the module's reachable code registered a panic hook: the reach
 * walk named `__rho_panic_hook_set` (the lowered `setPanicHook` site), so
 * the trap body emits its hook-firing variant, the registration helper and
 * the fire path join the module, and the export entries' prologues clear
 * the re-entry flag beside the kind word. Off in every other build, whose
 * bytes stay byte-identical to the shape before the hook existed.
 * `emitWasm` sets this after the reach closure; it runs to completion
 * before another emit starts.
 */
export let hookEmit = false;
/**
 * The panic mode of the module currently being emitted (item 129):
 * `EmitOptions.panic === "unwind"`. An unwind build lowers `__rho_trap` to
 * a `throw` of the module's trap tag, wraps every cleanup-carrying function
 * in a `try_table` landing pad, converts the `std/process` exit import's
 * call site to the exit tag's throw, and terminates the unwinding at the
 * export boundary (record write + the ordinary `unreachable`). False (the
 * default, and every floor-decided build until the engines measure clean):
 * today's shapes, byte for byte.
 */
export let unwindEmit = false;
/**
 * The trap tag's tag-section index (an unwind build only; the tags sit in
 * their own index space). The tag's signature carries the six record words
 * as parameters — `__rho_trap` throws them, the boundary's typed catch
 * receives them at its landing and writes the record from them.
 */
export let trapTagEmit = -1;
/**
 * The exit tag's tag-section index, or -1 when the module never throws it
 * (no kept `rho_process.procExitHost` extern). The tag carries the exit
 * status; the boundary's exit catch hands it to the same host import the
 * source-level call would have.
 */
export let exitTagEmit = -1;
/**
 * The interned type index of the trap landing's block type — the
 * multi-value blocktype `() -> (6 x i32)` the typed catch delivers. A
 * positive s33 blocktype encoding (type-section index), unlike the valtype
 * shorthands the other landings use.
 */
export let trapBlockTypeEmit = -1;
/**
 * The import index of the kept `rho_process.procExitHost` extern (the
 * `std/process` exit handoff), or -1. The boundary's exit landing calls it
 * — the ordinary host handoff, after the unwind ran the pads.
 */
export let fnProcExitHost = -1;
/**
 * The landing wrapper's outermost block type per function (an unwind build
 * only): the function's own flattened results, as an interned type index —
 * a multi-value blocktype. The block's end is what hands the wrapper's
 * normal-completion state to the function frame, so it must carry exactly
 * the function's results; single-result and unit functions use the valtype
 * shorthand or void and need no entry here.
 */
export let unwindBlockTypesEmit: Map<IrFunc, number> | undefined = undefined;

/**
 * The fire function's registered name — the core route's rho source lives in
 * a module whose functions carry the loader's module prefix
 * (`builtins.panicHookFire`; the `$N` suffix law can shift the head), so the
 * emitter resolves the variant trap body's call target through the name the
 * reach walk actually rooted. Empty when no registration exists.
 */
export let hookFireName = "";
/**
 * Whether the build exports `rho_gc_collect` (`EmitOptions.cycleCollector`):
 * the collector's helpers, the scratch stack and its globals join the
 * module. Off in a reset-only build, which links the registry but carries no
 * collector.
 */
export let gcCollectEmit = false;
/**
 * Absolute base address of the shape table in the static data (above the
 * string pool, 8-aligned; the data section writes it as its own segment).
 * The gc body emitters embed it as an immediate. Set only on a gc build;
 * `emitWasm` sets it before anything references it.
 */
export let gcShapesBase = 0;
/**
 * The gc globals' absolute indices, assigned in `emitWasm` after the
 * stack-budget check decided the core four: g_gc_head, then — a collector
 * build only — the scratch stack's base/top/cap. -1 when the build carries
 * none.
 */
export let globalGcHead = -1;
export let globalGcWorkBase = -1;
export let globalGcWorkTop = -1;
export let globalGcWorkCap = -1;

/**
 * Whether the module currently being emitted is a threads build
 * (`[build].features` includes `"threads"`): the memory is an IMPORTED
 * shared memory (module `rho`, field `memory` — the host creates one
 * `WebAssembly.Memory({ initial, maximum, shared: true })` and hands the
 * same object to every instance, which is the only way two instances see
 * one buffer), the shared region is reserved below the heap, and the
 * atomic inlines (`rho_atomic_*`, see plan.ts) may expand. Every other
 * build keeps the defined memory and the plain sections — byte-identical
 * to the pre-threads shapes. `emitWasm` sets it (with `sharedRegionEmit`)
 * before emitting anything; it runs to completion before another emit
 * starts.
 */
export let threadsEmit = false;
/**
 * Whether the module currently being emitted declares the `tail-call` tier
 * (`[build].features` includes `"tail-call"`): a lowered `return f(...)` /
 * trailing-call shape the RC pass left as an adjacent `call` + `return`
 * emits the proposal's `return_call` (or `return_call_indirect` through a
 * fn value) instead of call-then-return, so the caller's frame does not
 * survive the call. Every other build never meets the tail form — the
 * bytes stay exactly the plain shapes — and a build whose emitted code
 * carries no return_call records no tier at all (the per-site presence
 * law, like `simd`'s v128 detection). `emitWasm` sets it before emitting
 * anything; it runs to completion before another emit starts.
 */
export let tailCallEmit = false;
/**
 * The threads build's shared-region base address (see SHARED_REGION_BYTES):
 * the `i32.const` the `rho_atomic_region_base` inline expands to. Negative
 * on every non-threads build, which never meets the inline.
 */
export let sharedRegionEmit = -1;
/**
 * The boundary region's base address (the closures-out slice — layout.ts's
 * constants name its inhabitants): the invoke area `rho_invoke`'s
 * trampolines read, the entry-context save stack the nested-entry law
 * saves and restores, and the registration table's cells. Negative on
 * every build whose surface carries no fn value — nothing meets the
 * region. `emitWasm` reserves the block (the heap start bumps past it) and
 * sets this before any body or prologue emits.
 */
export let boundaryRegionEmit = -1;

/**
 * The static-closures build's immortal closure pool (`EmitOptions.staticClosures`):
 * each NON-CAPTURING `allocClosure` instruction mapped to its pool block's
 * linear-memory address (one block per distinct capture-layout tag and
 * remapped funcref-table slot, laid out in deterministic kept-function
 * order). The instruction emitter folds such a site to `i32.const <address>`
 * — no allocation, no slot store, and the RC twins range-check the address
 * out (it sits below `heapStart`, the string-literal pool's immortal law).
 * Undefined on every other build, whose `allocClosure` sites emit unchanged.
 * `emitWasm` sets it after the table compaction assigned the final slot
 * numbers, before any body is emitted; it runs to completion before another
 * emit starts.
 */
export let closurePoolEmit: Map<IrInstr, number> | undefined;

/**
 * The static data's base address of the module currently being emitted
 * (`EmitOptions.poolBase` — STRING_POOL_BASE in every build but the dynamic
 * shape's relocated pool): where the lowering baked its literal addresses,
 * so the emitter's own constant sites (an interpolation piece's data
 * pointer) and the data segment land on the same numbers. `emitWasm` sets it
 * before any body emits; it runs to completion before another emit starts.
 */
export let poolBaseEmit: number = 4096;

/**
 * The aggregate-constant pool's root constants (`IrModule.constPool`), each
 * mapped to its object's linear-memory address. The instruction emitter
 * folds a `constAddr` mention to `i32.const <address>` — no allocation, and
 * the RC twins range-check the address out (it sits below `heapStart`, the
 * string-literal pool's immortal law). The map carries only the constants
 * the kept functions mention: the pool prunes with the tree shaking, so an
 * unused aggregate constant costs no segment bytes. `emitWasm` sets it
 * after the reachability walk, before any body is emitted.
 */
export let constPoolEmit: Map<string, number> | undefined;

/**
 * Whether the module currently being emitted carries the source map
 * (`EmitOptions.sourcemap`): the statement-boundary stamps (`smStmt`) the
 * lowering left record one mapping each and emit no code, the span-carrying
 * instructions and the hand-emitted trap calls record their sites, and the
 * finished module gains the `sourceMappingURL` custom section. Off in every
 * other build, whose bytes are exactly the plain shape's. `emitWasm` sets it
 * before any body emits; it runs to completion before another emit starts.
 */
export let smEmit = false;

/**
 * The per-body mapping collector of the user body currently being emitted:
 * `(sourceOffset)` records one mapping at the collector's own current byte
 * offset. The hand-emitted checked-operation paths (bounds, window, division,
 * overflow, the optional-extern guard) call it right before their
 * `__rho_trap` call byte, with the site offset the record carries, so the
 * map pins the trapping line at the call site. Undefined outside a user
 * body (the runtime helpers and the `_start` wrapper carry no mappings), and
 * on every non-source-map build. `FuncEmitter.emit` installs one for its own
 * body and clears it on the way out; `emitWasm` runs to completion before
 * another emit starts.
 */
export let smSiteMark: ((sourceOffset: number) => void) | undefined = undefined;

// The state writers. Only emitWasm reassigns these variables (the state
// cells, import indices and build flags above); ESM imports are read-only,
// so each reassignment goes through one setter in the variable's own module.
export function setStackEmit(v: { on: boolean; budget: number }): void { stackEmit = v; }
export function setTraceEmit(v: boolean): void { traceEmit = v; }
export function setTailCallEmit(v: boolean): void { tailCallEmit = v; }
export function setTraceNamesEmit(v: Map<string, { ptr: number; len: number }> | undefined): void { traceNamesEmit = v; }
export function setDebugStepEmit(v: { base: number; frames: Map<string, DebugFrameInfo> } | undefined): void { debugStepEmit = v; }
export function setCovEmitBase(v: number): void { covEmitBase = v; }
export function setGcRawHeads(v: number): void { gcRawHeads = v; }
export function setHeapBase(v: number): void { heapBase = v; }
export function setImportedFuncs(v: number): void { importedFuncs = v; }
export function setFnRhoOom(v: number): void { fnRhoOom = v; }
export function setFnFdWrite(v: number): void { fnFdWrite = v; }
export function setFnFdRead(v: number): void { fnFdRead = v; }
export function setFnProcExit(v: number): void { fnProcExit = v; }
export function setOomEmit(v: "trap" | "hook"): void { oomEmit = v; }
export function setFixedMemoryEmit(v: boolean): void { fixedMemoryEmit = v; }
export function setOverflowChecksEmit(v: boolean): void { overflowChecksEmit = v; }
export function setAllocLogEmit(v: boolean): void { allocLogEmit = v; }
export function setDropHookIndices(v: Map<number, number>): void { dropHookIndices = v; }
export function setGcEmit(v: boolean): void { gcEmit = v; }
export function setHookEmit(v: boolean): void { hookEmit = v; }
export function setUnwindEmit(v: boolean): void { unwindEmit = v; }
export function setTrapTagEmit(v: number): void { trapTagEmit = v; }
export function setExitTagEmit(v: number): void { exitTagEmit = v; }
export function setTrapBlockTypeEmit(v: number): void { trapBlockTypeEmit = v; }
export function setFnProcExitHost(v: number): void { fnProcExitHost = v; }
export function setUnwindBlockTypesEmit(v: Map<IrFunc, number> | undefined): void { unwindBlockTypesEmit = v; }
export function setHookFireName(v: string): void { hookFireName = v; }
export function setGcCollectEmit(v: boolean): void { gcCollectEmit = v; }
export function setGcShapesBase(v: number): void { gcShapesBase = v; }
export function setGlobalGcHead(v: number): void { globalGcHead = v; }
export function setGlobalGcWorkBase(v: number): void { globalGcWorkBase = v; }
export function setGlobalGcWorkTop(v: number): void { globalGcWorkTop = v; }
export function setGlobalGcWorkCap(v: number): void { globalGcWorkCap = v; }
export function setThreadsEmit(v: boolean): void { threadsEmit = v; }
export function setSharedRegionEmit(v: number): void { sharedRegionEmit = v; }
export function setBoundaryRegionEmit(v: number): void { boundaryRegionEmit = v; }
export function setClosurePoolEmit(v: Map<IrInstr, number> | undefined): void { closurePoolEmit = v; }
export function setPoolBaseEmit(v: number): void { poolBaseEmit = v; }
export function setConstPoolEmit(v: Map<string, number> | undefined): void { constPoolEmit = v; }
export function setSmEmit(v: boolean): void { smEmit = v; }
export function setSmSiteMark(v: ((sourceOffset: number) => void) | undefined): void { smSiteMark = v; }

/**
 * The link record's per-function segment reference hook (the link slices'
 * consumer-side pruning lists): the instruction emitter calls it with every
 * data address it bakes — the string-literal pool, the constant pool's runs,
 * the static-closures pool — and the current hook resolves the address to
 * the data section's segment id. `emitWasm` installs the lookup once (the
 * build's segment extents) and swaps the receiving set per kept function;
 * the collected sets ride the IrFunc as `segRefs` for the link plan.
 * Undefined outside a library build — nothing records.
 */
export let segRefEmit: ((addr: number) => void) | undefined;
export function setSegRefEmit(v: ((addr: number) => void) | undefined): void { segRefEmit = v; }
