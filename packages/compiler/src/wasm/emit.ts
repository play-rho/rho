/**
 * WebAssembly binary emitter for post-RC rho IR.
 *
 * Emits a self-contained Wasm module with:
 * - Linear memory (initial 1 page by default — auto-fitted up to hold the
 *   static data when a pool-heavy module needs it; grows geometrically on
 *   demand; build options set the initial size, a maximum, or a fixed-size
 *   mode; see EmitOptions) whose failure to grow is reported through the trap
 *   record (kind 2, out of memory) and a trap — or, in `oom: "hook"` mode,
 *   through the imported `rho.oom` as a clean host throw
 * - Bump allocator + RC runtime helpers: `rho_alloc`, `rho_dup`, `rho_drop`,
 *   plus `rho_alloc_string` and `__rho_live_objects`
 * - Size-class free lists: blocks whose strong and weak counts reach zero are
 *   recycled LIFO per power-of-two size class instead of being left to the
 *   bump pointer, so churn-shaped programs reuse memory instead of growing it
 * - Iterative type-tag-driven disposal walk inside `rho_drop`: dying children
 *   queue on a heap-backed drop stack, so freeing depth is bounded by linear
 *   memory, not by the Wasm call stack
 * - Bounds-checked element access: every array/bytes get, set and pop compares
 *   the index against the collection length unsigned and traps through
 *   `__rho_trap`, which fills the fixed trap record (kind, index, length,
 *   source offset — see ir.ts) before `unreachable`, so any engine without
 *   imports leaves a host-readable failure record. The `*_unchecked` twins and
 *   the range-analysis-elided sites skip the check.
 * - Integer division checks: every plain i32/i64 `/` or `%` the constant-
 *   divisor strength reduction did not reduce away compares the divisor
 *   against zero (and, for `/`, the dividend/divisor pair against MIN/-1)
 *   and traps through `__rho_trap` with kind 3 before the faulting
 *   instruction could execute.
 * - Integer overflow checks (debug builds only, `EmitOptions.debug`): every
 *   source-level `+`, `-` or `*` on i32/i64 — the lowering stamps those
 *   sites with their operator's span, `isOverflowCheckedBinop` — runs a
 *   per-op overflow test on the wrapped result and traps through
 *   `__rho_trap` with kind 9 and the operator's site, so a silent wrap
 *   becomes a located record. Release builds stamp nothing and wrap, and
 *   the lowering's own arithmetic (cursor steps, address registers) never
 *   carries the stamp, so it stays unchecked in every build.
 * - Shadow call stack (debug builds only, the same `EmitOptions.debug`):
 *   every call whose callee has a rho frame pushes one entry — the CALLER
 *   function's pool-interned name and the call site's source offset — onto
 *   a linear-memory shadow stack (state cells at TRACE_STACK_BASE, entries
 *   bump-reserved, doubling; see ir.ts), and every return path pops the
 *   innermost entry.
 *   A trap unwinds without running any return path, so the frames in flight
 *   survive in memory until the host renders them innermost-first as
 *   `at fn (file:line:col) ← ...` after the trap's own line; a runaway
 *   recursion's trace is depth-capped by the host (TRACE_STACK_MAX_FRAMES).
 *   `main` and the `pub fn` exports reset the entry count like they reset
 *   g_stack, so re-entry after a trap starts clean; the budget's frameBytes
 *   charges TRACE_ENTRY_BYTES extra per frame in a debug build, so the two
 *   features compose. Release builds push nothing, include no helper and
 *   stay byte-identical to the unchecked shape.
 * - Stack-budget check (on by default; `stackBudget: false` restores the
 *   check-free shape): one mutable global counts the stack bytes every
 *   function prologue charges (`frameBytes`, measured per function from its
 *   locals and its emitted body's peak operand-stack depth) and every return
 *   path discharges; past the budget the prologue traps with kind 4, naming
 *   the budget, the bytes already charged, and the entering function's
 *   declaration. `main` and the `pub fn` exports reset the count, so a
 *   trapped call cannot poison re-entry.
 * - Assertion builtins: `assert`/`debug_assert`/`unreachable` lower to a
 *   compare (or nothing) plus `__rho_trap` with kind 5, carrying the
 *   message's string-pool address and byte length in the record's
 *   msgPtr/msgLen words for the host to read after the trap.
 * - Exported functions: `main` (when present) with its WASI-command `_start`
 *   wrapper, every root-module `pub fn` under its own name, `memory` and the
 *   leak-check helper. Imports exist only for what the module reaches: WASI
 *   `fd_write`/`fd_read` when it prints or reads, `proc_exit` when it has a
 *   `main`, `rho.oom` only in hook mode with allocation reachable, and one
 *   entry per reachable `extern` declaration (an uncalled extern contributes
 *   no import, so tree-shaking keeps the import section to what the code
 *   actually calls). A module without I/O, without the hook and without a
 *   called extern loads with an empty import object.
 * - Custom sections: the standard `name` section (module and function names
 *   for profilers) and rho's `rho_abi` section (ABI version, compiler
 *   version, export signatures, and the import signatures of the reachable
 *   `extern` declarations)
 *
 * Zero Node-only dependencies for browser compatibility.
 */

/**
 * Build-time emit options, set by the host (or the CLI from rho.toml and
 * flags) to shape the module's memory, out-of-memory reporting and feature
 * gates.
 */
export interface EmitOptions {
  /**
   * The wasm feature tiers the build declares, spelled exactly (default
   * undefined: today's default surface applies — the SIMD tier available,
   * everything else baseline). A spelled list is the law for this build:
   * a tier it omits is refused at its use sites (`"simd"` omitted rejects
   * every SIMD method, splat and window load/store with a pointed E0213
   * diagnostic — the gate cannot be defeated by program code), and every
   * RESERVED tier it spells is recorded into the module's `rho_abi` section,
   * declaring the run target: hosts probe each recorded feature with
   * `WebAssembly.validate` before instantiating and refuse naming the
   * missing ones (see features.ts — the reserved tiers have no codegen yet,
   * so spelling one is a declaration, not a code change). Unknown names are
   * a compile error naming the known set.
   *
   * The baseline tier (core + bulk memory, multi-value, sign extension,
   * non-trapping float-to-int, reference types) needs no entry: everything
   * rho lowers to it by default, and a module whose code carries no v128
   * records no feature at all — it instantiates on any baseline engine.
   */
  features?: string[];
  /**
   * DEPRECATED — the SIMD tier's old spelling, kept one release; spell
   * `features` instead (`simd: false` is `features: []`, `simd: true` is
   * `features: ["simd"]`). It feeds the same CHECK-time gate the features
   * list drives: the type checker rejects every SIMD method — the V128
   * arithmetic methods, the f32x4/i32x4 splats and the four-lane window
   * loads/stores over Array/Bytes — with a pointed E0213 diagnostic, so a
   * build that turns the surface off cannot be defeated by program code.
   * The gate exists for deployment targets whose engines predate wasm SIMD
   * (the fixed-width SIMD proposal reached Chrome/Edge 91, Opera 77,
   * Firefox 89, Safari and iOS 16.4, Samsung Internet 16, and the V8 9.1
   * runtimes Node 16.4 and Deno 1.9): a module carrying v128 instructions
   * does not even compile in an older engine, so code that must run there
   * builds with the SIMD tier off and fails early, at the call sites,
   * instead of late, at instantiation. When both spellings appear, the
   * `features` list decides (`simd` is ignored, as any deprecated alias is).
   */
  simd?: boolean;
  /**
   * How a failed memory grow reports. `"trap"` (the default) fills the trap
   * record with kind 2 and traps: no import exists, so the module runs on any
   * engine, and a host reads the record from the exported memory after the
   * trap. `"hook"` emits the compiler's own `rho.oom` import and calls it;
   * the host shim throws `RhoOOM`, a catchable error instead of a trap. A
   * module that cannot allocate imports nothing in either mode.
   */
  oom?: "trap" | "hook";
  /**
   * Initial linear memory in 64 KiB pages. Default: auto-fit — the larger of
   * 1 page and the smallest page count that holds the module's static data
   * (the runtime's low-memory areas, the string literal pool, and the source
   * name region; the pool's end is `heapStart`, where the bump allocator
   * starts). A static data segment must fit the initial memory for the engine
   * to instantiate the module at all, so a pool-heavy default build grows the
   * reservation instead of emitting a module no engine accepts. An explicit
   * value is a contract instead: a module whose static data needs more pages
   * is rejected at compile time with the required page count in the message,
   * never silently auto-fit past a number the build asked for. The bump
   * allocator always starts at `heapStart` and grows on demand either way —
   * the initial reservation only has to hold the static data, not the heap.
   */
  initialPages?: number;
  /**
   * Maximum linear memory in 64 KiB pages; the memory section carries the
   * cap, so `memory.grow` refuses past it and the OOM path fires. Must be at
   * least the effective initial size (after auto-fit when `initialPages` is
   * omitted).
   */
  maxPages?: number;
  /**
   * Fixed-size mode: the memory section pins the maximum at the initial
   * size and every growth attempt takes the OOM path directly —
   * `memory.grow` never runs. An allocating program built this way OOMs as
   * soon as its heap outgrows the fixed reservation.
   */
  fixedMemory?: boolean;
  /**
   * The module's name, written into the standard `name` custom section's
   * module-name subsection (profilers show it). Absent: no module-name
   * subsection.
   */
  moduleName?: string;
  /**
   * The compiler's version, written into the `rho_abi` custom section next
   * to the ABI version and the export signatures.
   */
  compilerVersion?: string;
  /**
   * The stack-byte budget the emitted check enforces, or `false` to emit no
   * check at all. Default 524288 (512 KiB) — the smallest native wasm stack
   * across the engines this toolchain targets (wasmtime's 512 KiB fiber
   * stack is the floor; V8's and JavaScriptCore's sit near 1 MiB), with the
   * check's fixed per-frame overhead (`FRAME_FIXED_OVERHEAD_BYTES`) standing
   * in the remaining margin.
   *
   * With a budget, the module carries one extra mutable global (g_stack,
   * starting 0). At emit time every function's frame size is measured —
   * `frameBytes = FRAME_FIXED_OVERHEAD_BYTES + 8 × (frame slots + peak
   * operand-stack depth)`, both read from the emitted body, the peak by
   * `scanBodyMaxStack`. Every prologue first asks whether the charge would
   * pass the budget and traps with trap kind 4 (stack budget exceeded; the
   * record names the budget, the bytes charged so far, and the entering
   * function's declaration offset) before charging; every return path
   * discharges the same frameBytes. `main` and every root-module `pub fn`
   * export reset the count to 0 in their prologues — globals persist across
   * calls on the instance contract, so a prior trap (which unwinds without
   * running the discharges) must not poison re-entry. The reset is
   * unconditional because a prologue cannot tell a host entry from an
   * internal call, which means a call chain that passes through an exported
   * function restarts the count — the check bounds the bytes of a chain that
   * stays inside ordinary functions.
   *
   * The fixed overhead stands in for the engine's own per-frame native cost
   * (return address, saved registers, frame setup): it is calibrated so the
   * budget fires while the engine still has stack to give — Node's wasm
   * stack fits roughly 1,900 ten-local frames (about 531 bytes each), a size
   * this check counts at 552 bytes, so a 512 KiB budget holds ~950 of them.
   * `stackBudget: false` restores the check-free behavior exactly — no
   * global, no prologue work, and runaway recursion is the engine's stack
   * overflow alone.
   */
  stackBudget?: number | false;
  /**
   * Emit the debug-build instrumentation (default false): the `debug_assert`
   * checks — the lowering drops the call entirely when this is off — and the
   * integer overflow checks. With the checks on, every source-level `+`, `-`
   * and `*` on i32/i64 (the lowering stamps those sites with the operator's
   * span; `isOverflowCheckedBinop`) runs a per-op overflow test on the
   * wrapped result and traps through `__rho_trap` with kind 9, the operands'
   * low 32 bits and the operator's site — `integer overflow at
   * file:line:col`, the division fault's shape. Release keeps the wasm
   * wrapping contract: no test, no record, byte-identical to the unchecked
   * shape. Arithmetic the lowering introduced itself (loop cursor steps,
   * strength-reduced address registers) never carries the stamp and is never
   * checked in either build. With debug off a `debug_assert` call compiles
   * to nothing: its condition was type-checked but is not evaluated, so a
   * debug_assert condition must be side-effect-free to stay meaningful in
   * release builds. Plain `assert` and `unreachable` are unaffected.
   *
   * The flag's third instrument is the shadow call stack: every IR-level
   * call pushes (caller's pool-interned name, call-site offset) onto a
   * linear-memory shadow stack and every return path pops it, so after a
   * trap the frames in flight are still there for the host to render as an
   * `at fn (file:line:col) ← ...` call stack (see the header's shadow-stack
   * bullet and TRACE_STACK_BASE in ir.ts). The lowering interns the function
   * names the entries carry; the stack-budget's frameBytes charges
   * TRACE_ENTRY_BYTES extra per frame so the depth check accounts for the
   * shadow words. Like every debug instrument, release builds carry none of
   * it.
   *
   * `"full"` is the INSTRUMENTED build: everything `true` carries (the
   * debug_assert checks, the overflow checks, the shadow call stack) plus
   * the step hook — the lowering (which reads the same flag) inserts a
   * `rho_debug.step` extern call at every statement boundary and records
   * the sites in `IrModule.debugInfo`, and the emitter spills each site's
   * visible locals into the frame shadow block around the import call and
   * spells the layout in a `rho_debug` custom section (the DAP adapter's
   * map). A build that asks for `"full"` but whose program carries no
   * statement boundary records no sites, no section and no import — it
   * stays byte-identical to the plain `true` build, the invariant the
   * debug tests pin.
   */
  debug?: boolean | "full";
  /**
   * Record every heap allocation in a side table keyed by address, for the
   * host's leak report (default false). Every `rho_alloc` stores the block's
   * (type tag, allocation-site offset) at its address — the site is the
   * allocating expression's source offset where the lowering carries one,
   * 0 for allocations inside shared runtime helpers — and every disposal
   * removes the entry, so the table holds exactly the objects the exit-time
   * leak counter counts. `rho run --leak-report` walks it after `main`
   * returns and prints the histogram (`3 × Node (allocated at main.rho:42)`),
   * resolving each offset against the source it compiled. The state cells the
   * host reads live at the fixed address ALLOC_LOG_STATE_ADDR (ir.ts); the
   * table itself is a bump-reserved open-addressing hash set that grows by
   * doubling. A build without the flag emits none of it — no third alloc
   * argument, no table code, byte-identical to the unchecked shape, the same
   * law `debug` keeps for its overflow checks.
   */
  allocLog?: boolean;
  /**
   * Library build: the module's API is its `pub fn` exports alone. `main`
   * is NOT a reachability root and is not exported even when the source
   * defines it — no `main` export, no `_start` WASI-command wrapper, and no
   * `proc_exit` import (a library is not a program: nothing runs by itself,
   * and a host drives the exports directly). Everything unreachable from
   * the exports tree-shakes away exactly as in a program build; a module
   * whose only callable surface is `main` comes out as the boundary helpers
   * and the leak counter alone. Default false (a program build).
   */
  library?: boolean;
  /**
   * Report sink: when set, `emitWasm` calls it once with the build report
   * (see `EmitReport`) after the module's bytes are complete — per-function
   * code-section sizes, the keep-reason chain behind every kept function,
   * the string pool's weight, and what the tree-shaking dropped. The report
   * is measurement only: setting it changes no emitted byte, so a reported
   * module and an unreported one are byte-identical. The CLI's
   * `rho build --report` renders the object as text; a host may as well
   * consume it directly.
   */
  onReport?: (report: EmitReport) => void;
  /**
   * Emit the run-report instrumentation (default false): a counter region
   * in linear memory — three i32 words (allocations, dups, drops) per kept
   * user function, reserved just below the bump heap — and one balanced
   * increment after every site the function's own code allocates through
   * (object constructions, calls to allocating runtime helpers) or moves a
   * reference through (`rho_dup`/`rho_drop` and their weak twins, the
   * inlined element-access sites included). The host reads the table after
   * a run through the exported memory — `rho run --report` prints it — so
   * "why is my loop slow" answers with the RC traffic and allocation sites
   * the loop actually executes. The instrumentation changes the module's
   * bytes and adds per-site work; a release build never sets it.
   */
  counters?: boolean;
  /**
   * Emit the per-statement coverage counters (default false): a counter
   * region in linear memory — one i32 word per statement boundary, placed
   * just below the bump heap — and one balanced increment at the top of
   * every statement's range, keyed by the statement's slot (its ordinal in
   * `IrModule.coverage`). The lowering stamps the sites (the same boundary
   * shape the step hook stamps); the emitter expands each stamp into the
   * plain i32 load-add-store — no import, no host callback, no shadow
   * blocks — so the per-statement cost is exactly the counter increment,
   * the standard instrumentation cost. The statement map rides the
   * `rho_debug` custom section's `cov` payload (base address plus every
   * slot's source span) and `EmitReport.coverage` for in-process hosts, so
   * a run's counters map back to lines per file. The instrumentation
   * changes the module's bytes; every other build carries none of it, and a
   * coverage build whose program has no statement boundaries emits no
   * region and no section — byte-identical to the plain release shape.
   */
  coverage?: boolean;
  /**
   * Link every heap object into a cycle registry and export
   * `rho_gc_collect() -> i32` (default false). The registry is intrusive:
   * `rho_alloc` grows every object by eight bytes — a next pointer and a
   * mark/state word riding a trailer after the payload (REG trailer, see
   * `emitRhoAllocBody`) — and links the block at allocation; the disposal
   * walk marks the word DEAD at death, and `rho_gc_collect` unlinks the stale
   * entries lazily. Alongside the trailer the build emits a shape table per
   * runtime type tag (the strong pointer-holding field offsets; enums per
   * variant; the builtin collection tags' element and hash-slot walks are
   * inline in the collector), which is what the collector walks instead of a
   * per-type branch ladder.
   *
   * `rho_gc_collect` runs Bacon–Rajan trial deletion over the whole heap,
   * synchronously, in five passes: stale-entry unlink and count snapshot
   * (`buffered = strong_rc` per object), the subtract-internal-references
   * pass (every strong edge from a registered object decrements its
   * target's buffered count, leaving the EXTERNAL reference count — for RC
   * the internal count IS the strong count, so this pass computes each
   * object's rootness), the root-restoration flood (everything reachable
   * from an externally-referenced object is marked live), the garbage flood
   * (the remaining white objects flood-mark gray and count the subgraph's
   * nodes, internal edges and connected islands — the freed answer is the
   * subgraph's circuit rank `edges - nodes + islands`, the number of
   * independent cycles), and the disposal pass (each gray object dies once,
   * guarded by its color: its Drop hook runs, its children's counts decay,
   * its buffers and block recycle, and the live counter drops with it).
   * Returns the number of cycles freed — deterministic for a deterministic
   * program, because the registry order is allocation order.
   *
   * The pass is full-heap and O(live) (the scratch stacks are bump-reserved,
   * doubling, reused across calls). It is legal at any point where the
   * program is not mid-call: a value the HOST holds across calls (a view, a
   * rich result awaiting `rho_abi_free`, a pointer kept in a JS variable)
   * carries a strong count that no heap object owns, so the trial deletion
   * reads it as an external reference and roots the flood at it — live views
   * need no ceremony. A `Drop` hook that runs during the disposal pass may
   * allocate (its objects start marked live and sit out the current pass)
   * and may drop other objects (the death walk's DEAD marking and the color
   * guards keep every object to one disposal); it must not RESURRECT a
   * garbage object by storing it somewhere live — the standard finalizer law.
   *
   * Everything is opt-in: a build without the flag emits no trailer, no
   * registry write, no table and no export, and stays byte-identical to the
   * plain shape (the same law `debug` and `allocLog` keep).
   */
  cycleCollector?: boolean;
  /**
   * Export `rho_abi_reset() -> i32` (default false): drop every object in
   * the cycle registry (each Drop hook running exactly once per object, in
   * registry order — allocation order), then reset the allocator wholesale —
   * the bump pointer back to `heapStart`, all 32 free-list heads emptied,
   * the live counter and the registry head zeroed, and (when the build also
   * carries them) the collector's scratch-stack cells and the alloc-log
   * table cells zeroed so the next allocation re-reserves them fresh.
   * Returns the number of objects dropped. The per-request tool for
   * request-shaped workloads: a server handles each request in a fresh
   * module state without re-instantiating.
   *
   * THE VIEW LAW: a reset drops objects the program cannot see anymore —
   * including one the HOST holds a view over. A reset is legal only while
   * the host holds no view and no unreleased rich result: the generated web
   * glue refuses `reset()` by name while any view it handed out is live
   * (the glue's own registry sees them); a raw `WebAssembly.Instance` host
   * upholds the law itself. Like `cycleCollector`, the flag is pay-for-what-
   * you-use: a build without it exports nothing and stays byte-identical to
   * the plain shape.
   */
  heapReset?: boolean;
}

/** One code-section function's line of the build report (see `EmitReport`). */
export interface ReportFunction {
  /** The name the module's `name` section carries (runtime helpers included). */
  name: string;
  /**
   * The function's weight in the code section: the body's LEB size prefix
   * plus the encoded body bytes — exactly the bytes the section spends on
   * this one entry, so the entries' sizes and the one count prefix sum to
   * the section's payload.
   */
  bodyBytes: number;
  /** User function, demand-included runtime helper, or the `_start` wrapper. */
  kind: "user" | "runtime" | "start";
  /**
   * The chain of reasons the tree-shaking kept a user function, root first:
   * the root step is `main (program entry)` or `<name> (export)`, every
   * further step `<parent> (call)` / `(closure)` / `(vtable)` — the edge
   * that first discovered the function, parent being the function whose
   * body holds that discovering site. Absent for runtime helpers and the
   * `_start` wrapper.
   */
  keptChain?: string[];
  /**
   * Source offset of the declaration's name in the source the compiler was
   * given, when the function lowered from a checked declaration (closure
   * bodies have none). A host maps the offset onto its units — the CLI's
   * per-unit aggregation resolves it against the loaded modules.
   */
  declOffset?: number;
}

/**
 * The build report `EmitOptions.onReport` receives: measurement over the
 * finished module, byte-exact against the emitted section sizes.
 */
export interface EmitReport {
  /**
   * Every defined function, in code-section order: the demand-included
   * runtime helpers first, then the kept user functions in IR declaration
   * order, then the `_start` wrapper when the module has a `main`.
   */
  functions: ReportFunction[];
  /** The code section's full encoded weight: id byte, size prefix, payload. */
  codeSectionBytes: number;
  /** The data section's full encoded weight (0 when the module has none). */
  dataSectionBytes: number;
  /** The whole module's byte length. */
  moduleBytes: number;
  /** Distinct string literals and their total weight in the static data. */
  stringPoolEntries: number;
  stringPoolBytes: number;
  /** The module's imports, in section order, as `module.name`. */
  imports: string[];
  /** Reachable extern declarations that became imports (IR names, in order). */
  externsKept: string[];
  /** Extern declarations the tree-shaking dropped (IR names, sorted). */
  externsDropped: string[];
  /** User functions the tree-shaking dropped (sorted). */
  dropped: string[];
  /**
   * The run-report counter table when `EmitOptions.counters` is on: its
   * base address in linear memory and the per-function order — function at
   * ordinal i owns the three words `base + 12*i .. base + 12*i + 8`
   * (allocations, dups, drops, each one i32 little-endian).
   */
  counters?: { base: number; funcs: string[] };
  /**
   * The coverage counter region when `EmitOptions.coverage` is on: its base
   * address in linear memory and the statement map — statement slot i owns
   * the word `base + 4*i` (one i32 little-endian execution count) and
   * carries the source span `stmts[i]`, composite coordinates exactly as
   * the `rho_debug` section's `cov` payload spells them. A host maps the
   * spans onto per-file lines (the same offset law the diagnostics use) and
   * reports covered/total statements and an LCOV trace.
   */
  coverage?: { base: number; stmts: { start: number; end: number }[] };
  /**
   * The `rho_debug` custom section when the build carries one (the
   * instrumented build's step-hook map, the coverage build's statement map,
   * or both): the section's full encoded weight (id byte, size prefix,
   * payload) and the table sizes the payload spells — the frames of the
   * functions the build KEPT (a tree-shaken body's frame is dropped), the
   * locals those frames record once each, and the statement sites. The
   * measurement `rho build --report` prints against the code section; a
   * plain build carries no section and reports none.
   */
  debugSection?: { bytes: number; frames: number; locals: number; steps: number };
}

// RHO_ABI_VERSION lives in host.ts: it is the host-side contract
// (instantiateRho refuses a module whose section names a different version),
// and host.ts must stay free of the emitter — the landing page's barrel
// import tree-shakes down to the modules it actually uses, and an emitter
// edge out of host.ts drags runtime names into every page that only wanted
// the host shims.
import { RHO_ABI_VERSION } from "../host.js";
import { ABI_VALUE_KIND_CODES, boundaryAbiValue, RhoAbiValueType } from "../abi.js";
import { isWasmFeatureName, recordedWasmFeatures, WASM_FEATURES } from "../features.js";
import { recordedCapabilities } from "../capabilities.js";
import { GroupArrayLayout, layoutFromWidths, parseGroupArrayHelper } from "../grouparray.js";
import { emitRhoAbiAllocBody, emitRhoAbiAllocObjBody } from "./abiwrappers.js";

import {
  DebugFrameInfo,
  DebugStepLocal,
  InterpPieceKind,
  IrBinOp,
  IrFunc,
  IrInstr,
  IrModule,
  STRING_POOL_BASE,
  TRAP_KIND_ASSERT,
  TRAP_KIND_STACK,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_EXTERN,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_INT_OVERFLOW,
  TRAP_KIND_NONE,
  TRAP_KIND_OOM,
  TRAP_RECORD_ADDR,
  TRAP_SOURCE_NAME,
  TRAP_SOURCE_NAME_CAPACITY,
  ALLOC_LOG_ENTRY_SIZE,
  ALLOC_LOG_STATE_ADDR,
  TRACE_ENTRY_BYTES,
  TRACE_STACK_BASE,
  TRACE_STACK_CAPACITY,
  TRACE_STACK_COUNT,
  TRACE_STACK_INIT_CAP,
  isOverflowCheckedBinop,
  NarrowLaw,
} from "../ir.js";
import {
  ARRAY_HEAP_TYPE_TAG,
  ARRAY_TYPE_TAG,
  ARRAY_BYTE_TYPE_TAG,
  BYTES_TYPE_TAG,
  MAP_KHEAP_TYPE_TAG,
  MAP_KVHEAP_TYPE_TAG,
  MAP_TYPE_TAG,
  MAP_VHEAP_TYPE_TAG,
  SET_HEAP_TYPE_TAG,
  SET_TYPE_TAG,
  STRING_TYPE_TAG,
  TYPE_TAG_LOW_MASK,
  TYPE_TAG_OFFSET,
  ParamDefault,
  WasmVal,
  flattenWasmParams,
  flattenWasmResults,
  EnumType,
  groupTypeMembers,
  inlineEnumSlotSpan,
  isGroupType,
  isInlineEnum,
  isValueStruct,
  isWeak,
  valueStructMembers,
} from "../types.js";
import {
  ByteWriter,
  ExportKind,
  SectionId,
  ValType,
  WASM_MAGIC,
  WASM_VERSION,
  valTypeByte,
} from "./encoder.js";
import { floatHelpers } from "./fmt_float.js";
import { specHelpers } from "./fmt_spec.js";
import { scanBodyCalls, scanBodyMaxStack, WasmFuncSig } from "./scan.js";

// Wasm opcodes
const OP_UNREACHABLE = 0x00;
const OP_BLOCK = 0x02;
const OP_LOOP = 0x03;
const OP_NOP = 0x01;
const OP_IF = 0x04;
const OP_ELSE = 0x05;
const OP_END = 0x0b;
const OP_BR = 0x0c;
const OP_BR_IF = 0x0d;
const OP_RETURN = 0x0f;
const OP_CALL = 0x10;
/** `call_indirect typeidx tableidx`: dispatch through the funcref table. */
const OP_CALL_INDIRECT = 0x11;
const OP_DROP = 0x1a;
const OP_SELECT = 0x1b;

/** Reference type byte for the funcref table. */
const REFTYPE_FUNCREF = 0x70;

/** Offset of a closure object's funcref-table slot (after header + type tag). */
const CLOSURE_FN_SLOT_OFFSET = 12;

const OP_LOCAL_GET = 0x20;
const OP_LOCAL_SET = 0x21;
const OP_LOCAL_TEE = 0x22;
const OP_GLOBAL_GET = 0x23;
const OP_GLOBAL_SET = 0x24;

const OP_I32_LOAD = 0x28;
const OP_I64_LOAD = 0x29;
const OP_F32_LOAD = 0x2a;
const OP_F64_LOAD = 0x2b;
const OP_I32_LOAD8_U = 0x2d;

const OP_I32_STORE = 0x36;
const OP_I64_STORE = 0x37;
const OP_F32_STORE = 0x38;
const OP_F64_STORE = 0x39;
const OP_I32_STORE8 = 0x3a;

const OP_MEMORY_SIZE = 0x3f;
const OP_MEMORY_GROW = 0x40;

const OP_I32_CONST = 0x41;
const OP_I64_CONST = 0x42;
const OP_F32_CONST = 0x43;
const OP_F64_CONST = 0x44;

const OP_I32_EQZ = 0x45;
const OP_I32_EQ = 0x46;
const OP_I32_NE = 0x47;
const OP_I32_LT_S = 0x48;
const OP_I32_GT_S = 0x4a;
const OP_I32_GT_U = 0x4b;
const OP_I32_LE_S = 0x4c;
/** `i32.le_u` — 0x4D, the unsigned twin of `le_s`. */
const OP_I32_LE_U = 0x4d;
const OP_I32_GE_S = 0x4e;
const OP_I32_GE_U = 0x4f;

const OP_I64_EQ = 0x51;
const OP_I64_NE = 0x52;
const OP_I64_LT_S = 0x53;
const OP_I64_GT_S = 0x55;
const OP_I64_LE_S = 0x57;
const OP_I64_GE_S = 0x59;
/** The i64 unsigned-comparison twins: `lt_u` 0x54, `gt_u` 0x56, `le_u` 0x58, `ge_u` 0x5A. */
const OP_I64_LT_U = 0x54;
const OP_I64_GT_U = 0x56;
const OP_I64_LE_U = 0x58;
const OP_I64_GE_U = 0x5a;

const OP_F32_EQ = 0x5b;
const OP_F32_NE = 0x5c;
const OP_F32_LT = 0x5d;
const OP_F32_GT = 0x5e;
const OP_F32_LE = 0x5f;
const OP_F32_GE = 0x60;

const OP_F64_EQ = 0x61;
const OP_F64_NE = 0x62;
const OP_F64_LT = 0x63;
const OP_F64_GT = 0x64;
const OP_F64_LE = 0x65;
const OP_F64_GE = 0x66;

const OP_I32_CLZ = 0x67;
/** `i32.ctz` (0x68) and `i32.popcnt` (0x69) — the bit-count twins of clz. */
const OP_I32_CTZ = 0x68;
const OP_I32_POPCNT = 0x69;
const OP_I32_ADD = 0x6a;
const OP_I32_SUB = 0x6b;
const OP_I32_MUL = 0x6c;
const OP_I32_DIV_S = 0x6d;
const OP_I32_REM_S = 0x6f;
const OP_I32_AND = 0x71;
const OP_I32_SHL = 0x74;
const OP_I32_SHR_S = 0x75;
/** `i32.rotr` — 0x77 is `rotl`; the opposite-direction twin. */
const OP_I32_ROTR = 0x78;

/** The i64 bit-count trio: clz 0x79, ctz 0x7a, popcnt 0x7b. */
const OP_I64_CLZ = 0x79;
const OP_I64_CTZ = 0x7a;
const OP_I64_POPCNT = 0x7b;
const OP_I64_ADD = 0x7c;
const OP_I64_SUB = 0x7d;
const OP_I64_MUL = 0x7e;
const OP_I64_DIV_S = 0x7f;
const OP_I64_REM_S = 0x81;
const OP_I64_SHR_S = 0x87;

const OP_F32_ABS = 0x8b;
const OP_F32_NEG = 0x8c;
const OP_F32_CEIL = 0x8d;
const OP_F32_FLOOR = 0x8e;
const OP_F32_TRUNC = 0x8f;
const OP_F32_NEAREST = 0x90;
const OP_F32_SQRT = 0x91;
const OP_F32_ADD = 0x92;
const OP_F32_SUB = 0x93;
const OP_F32_MUL = 0x94;
const OP_F32_DIV = 0x95;
const OP_F32_MIN = 0x96;
const OP_F32_MAX = 0x97;
const OP_F32_COPYSIGN = 0x98;

const OP_F64_ABS = 0x99;
const OP_F64_NEG = 0x9a;
const OP_F64_CEIL = 0x9b;
const OP_F64_FLOOR = 0x9c;
const OP_F64_TRUNC = 0x9d;
const OP_F64_NEAREST = 0x9e;
const OP_F64_SQRT = 0x9f;
const OP_F64_ADD = 0xa0;
const OP_F64_SUB = 0xa1;
const OP_F64_MUL = 0xa2;
const OP_F64_DIV = 0xa3;
const OP_F64_MIN = 0xa4;
const OP_F64_MAX = 0xa5;
const OP_F64_COPYSIGN = 0xa6;

const OP_I32_LT_U = 0x49;
const OP_I32_DIV_U = 0x6e;
const OP_I32_REM_U = 0x70;
const OP_I32_OR = 0x72;
const OP_I32_XOR = 0x73;
const OP_I32_SHR_U = 0x76;
const OP_I32_ROTL = 0x77;
const OP_I64_EQZ = 0x50;
const OP_I64_DIV_U = 0x80;
/** `i64.rem_u` — 0x81 is `rem_s`; the unsigned twin is 0x82. */
const OP_I64_REM_U = 0x82;
const OP_I64_AND = 0x83;
const OP_I64_OR = 0x84;
const OP_I64_XOR = 0x85;
const OP_I64_SHL = 0x86;
const OP_I64_SHR_U = 0x88;
/** `i64.rotl` (0x89) and `i64.rotr` (0x8a) — the i64 rotate pair. */
const OP_I64_ROTL = 0x89;
const OP_I64_ROTR = 0x8a;
const OP_I32_WRAP_I64 = 0xa7;
const OP_I64_EXTEND_I32_S = 0xac;
const OP_I64_EXTEND_I32_U = 0xad;
const OP_F32_CONVERT_I32_S = 0xb2;
/** `f32.convert_i32_u` — 0xB3: the unsigned conversion byte->f32 rides. */
const OP_F32_CONVERT_I32_U = 0xb3;
const OP_F32_CONVERT_I64_S = 0xb4;
/** `f32.convert_i64_u` — 0xB5: the unsigned conversion u64->f32 rides. */
const OP_F32_CONVERT_I64_U = 0xb5;
const OP_F32_DEMOTE_F64 = 0xb6;
const OP_F64_CONVERT_I32_S = 0xb7;
/** `f64.convert_i32_u` — 0xB8: the unsigned conversion byte->f64 rides. */
const OP_F64_CONVERT_I32_U = 0xb8;
const OP_F64_CONVERT_I64_S = 0xb9;
/** `f64.convert_i64_u` — 0xBA: the unsigned conversion u64->f64 rides. */
const OP_F64_CONVERT_I64_U = 0xba;
const OP_F64_PROMOTE_F32 = 0xbb;
const OP_I64_REINTERPRET_F64 = 0xbd;
const OP_I32_REINTERPRET_F32 = 0xbc;
const OP_F32_REINTERPRET_I32 = 0xbe;
const OP_F64_REINTERPRET_I64 = 0xbf;

// `0xFC`-prefixed opcodes: the saturating truncations of the non-trapping
// float-to-int conversion proposal, plus the bulk-memory `memory.copy` and
// `memory.fill`. The sub-opcode follows as a u32 immediate, then the memory
// index byte(s).
const OP_PREFIX_0FC = 0xfc;
const SUB_I32_TRUNC_SAT_F32_S = 0x00;
const SUB_I32_TRUNC_SAT_F64_S = 0x02;
const SUB_I64_TRUNC_SAT_F32_S = 0x04;
const SUB_I64_TRUNC_SAT_F64_S = 0x06;
/** The unsigned saturating twins (0x01/0x03): the float->u32 clamp lands on
 * 0..4294967295 — `3e9 as u32` is 3000000000, not the signed saturate 2^31-1.
 * The i64 pair (0x05/0x07) is the float->u64 row: 0..2^64-1, NaN -> 0. */
const SUB_I32_TRUNC_SAT_F32_U = 0x01;
const SUB_I32_TRUNC_SAT_F64_U = 0x03;
const SUB_I64_TRUNC_SAT_F32_U = 0x05;
const SUB_I64_TRUNC_SAT_F64_U = 0x07;
const SUB_MEMORY_COPY = 0x0a;
const SUB_MEMORY_FILL = 0x0b;

// `0xFD`-prefixed opcodes: the fixed-width SIMD proposal's 128-bit space. The
// sub-opcode follows as a u32 immediate; lane instructions take one more u32
// (the lane index), memory forms take a memarg (align, offset). Every number
// below is validated against the engines the tests run on (Node/V8 and
// wasmtime) by the compiler suite's SIMD module checks.
const OP_PREFIX_0FD = 0xfd;
const SUB_V128_LOAD = 0;
const SUB_V128_STORE = 11;
const SUB_I32X4_SPLAT = 17;
const SUB_F32X4_SPLAT = 19;
const SUB_I32X4_EXTRACT_LANE = 27;
const SUB_I32X4_REPLACE_LANE = 28;
const SUB_F32X4_EXTRACT_LANE = 31;
const SUB_F32X4_REPLACE_LANE = 32;
const SUB_V128_AND = 78;
const SUB_V128_OR = 80;
const SUB_V128_XOR = 81;
const SUB_I32X4_ADD = 174;
const SUB_I32X4_SUB = 177;
const SUB_I32X4_MUL = 181;
const SUB_F32X4_ABS = 224;
const SUB_F32X4_NEG = 225;
const SUB_F32X4_SQRT = 227;
const SUB_F32X4_ADD = 228;
const SUB_F32X4_SUB = 229;
const SUB_F32X4_MUL = 230;
const SUB_F32X4_DIV = 231;
const SUB_F32X4_MIN = 232;
const SUB_F32X4_MAX = 233;

/**
 * The v128 binop encoding per SIMD operator. The IR's v128 binops spell the
 * lane family in the operator name (`f32x4_add`, `i32x4_and`, ...), so the
 * (op, wasm) pair stays self-describing; the bit ops map to the lane-blind
 * v128.and/or/xor instructions. Undefined for any other operator (never
 * lowered at the v128 width).
 */
function simdBinOpEnc(op: IrBinOp): { prefix: number; sub: number } | undefined {
  switch (op) {
    case "f32x4_add": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_ADD };
    case "f32x4_sub": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_SUB };
    case "f32x4_mul": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_MUL };
    case "f32x4_div": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_DIV };
    case "f32x4_min": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_MIN };
    case "f32x4_max": return { prefix: OP_PREFIX_0FD, sub: SUB_F32X4_MAX };
    case "i32x4_add": return { prefix: OP_PREFIX_0FD, sub: SUB_I32X4_ADD };
    case "i32x4_sub": return { prefix: OP_PREFIX_0FD, sub: SUB_I32X4_SUB };
    case "i32x4_mul": return { prefix: OP_PREFIX_0FD, sub: SUB_I32X4_MUL };
    case "i32x4_and": return { prefix: OP_PREFIX_0FD, sub: SUB_V128_AND };
    case "i32x4_or": return { prefix: OP_PREFIX_0FD, sub: SUB_V128_OR };
    case "i32x4_xor": return { prefix: OP_PREFIX_0FD, sub: SUB_V128_XOR };
    default: return undefined;
  }
}

/**
 * Bulk-memory crossover points, in bytes. V8 lowers `memory.fill`/`memory.copy`
 * to builtin calls whose fixed cost exceeds a handful of inlined loop
 * iterations, so runtime paths branch: tight loop for small sizes, one bulk
 * instruction above the threshold. Measured on Node 24 / wasmtime 40, arm64.
 */
const RT_BULK_FILL_MIN = 256;
const RT_BULK_COPY_MIN = 16;

const BLOCK_VOID = 0x40;

// Fixed global indices
const GLOBAL_HEAP_PTR = 0;
const GLOBAL_LIVE_OBJECTS = 1;
/**
 * Source offset of the access helper call currently in flight, staged by the
 * caller (`i32.const offset; global.set`) before any direct call to a checked
 * element-access helper — the helpers' own bodies cannot know the call site,
 * so the cold trap path reads the global to fill the record's offset field.
 * Inlined access sites pass their offset as a `__rho_trap` argument instead
 * and never touch this global. Write-on-every-checked-helper-call, read
 * only on the trap path.
 */
const GLOBAL_TRAP_OFFSET = 2;
/**
 * The stack-bytes counter (present only when the stack-budget check is on —
 * see `EmitOptions.stackBudget`): every function prologue charges its
 * `frameBytes`, every return path discharges the same, and the prologue's
 * compare traps with kind 4 when the total would pass the budget. `main` and
 * every `pub fn` export reset it to 0 at entry, so a trapped (unwound,
 * never-discharged) call cannot poison the next host entry. Global index 3,
 * after g_trap_offset.
 */
const GLOBAL_STACK_BYTES = 3;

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
const FRAME_FIXED_OVERHEAD_BYTES = 448;

/**
 * The stack-budget configuration of the module currently being emitted, read
 * by FuncEmitter's prologue/return lowering and by the code-section loop's
 * frame-size patching. `emitWasm` sets it before emitting anything; it runs
 * to completion before another emit starts.
 */
let stackEmit: { on: boolean; budget: number } = { on: false, budget: DEFAULT_STACK_BUDGET };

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
let traceEmit = false;
/**
 * The function-name map the shadow entries carry (the lowering's
 * `IrModule.traceNames`, debug builds only): function name -> the pool
 * address and byte length of its UTF-8 name bytes. FuncEmitter resolves its
 * own function's entry once per function.
 */
let traceNamesEmit: Map<string, { ptr: number; len: number }> | undefined;
/**
 * The step hook's spill context (the instrumented `debug: "full"` build):
 * the frame shadow region's ABSOLUTE base address and the lowering's frames
 * by function name. FuncEmitter reads its own function's frame when it
 * meets a `debugStep`-stamped call: it spills the site's visible locals
 * into the frame's block, writes the (frame, stmt) header words and only
 * then emits the import call. Undefined on every build without step sites,
 * which keeps their call path (and bytes) exactly as before.
 */
let debugStepEmit: { base: number; frames: Map<string, DebugFrameInfo> } | undefined;
/**
 * The coverage build's counter region base (`EmitOptions.coverage`): the
 * absolute linear-memory address of word 0, one i32 per statement slot.
 * FuncEmitter meets a `covSlot`-stamped call and expands it into that
 * slot's increment — three instructions, no import, no host callback.
 * Negative on every other build, which keeps their call path (and bytes)
 * exactly as before.
 */
let covEmitBase = -1;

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
const FREE_HEADS = 3712;
const FREE_LIST_CLASSES = 32;
/** Raw blocks' free-list heads: `FREE_LIST_CLASSES` words in a gc build's
 * static data (0 in every other build, which keeps the shared table). */
let gcRawHeads = -1;

/**
 * Drop-stack state cells in the reserved runtime region (inside the
 * trap-record reservation's tail, below the source-name slot): the stack's
 * base address in the heap (0 = never reserved), the live entry count, and
 * the reserved entry capacity. The entries themselves live in a bump-reserved
 * heap region that grows by doubling — see `emitRhoDropPushBody` for the full
 * law.
 */
const DROP_STACK_BASE = 3864;
const DROP_STACK_TOP = 3868;
const DROP_STACK_CAP = 3872;
/** Entries of the first drop-stack reservation (later steps double it). */
const DROP_STACK_INIT_CAP = 64;

/**
 * Alloc-log state cells (ALLOC_LOG_STATE_ADDR in ir.ts, inside the
 * trap-record reservation's tail): the leak-report side table's base address
 * in the heap (0 = never reserved), its entry capacity (a power of two), the
 * live entry count, and the tombstone count. The entries live in a
 * bump-reserved heap region that grows by doubling — see
 * `emitRhoAllocLogPutBody` for the full law. Everything here is written only
 * by a module built with `EmitOptions.allocLog`; a release build leaves the
 * cells zeroed and the host reads "no log".
 */
const ALLOC_LOG_BASE = ALLOC_LOG_STATE_ADDR;
const ALLOC_LOG_CAP = ALLOC_LOG_STATE_ADDR + 4;
const ALLOC_LOG_USED = ALLOC_LOG_STATE_ADDR + 8;
const ALLOC_LOG_TOMB = ALLOC_LOG_STATE_ADDR + 12;
/** Entries of the first alloc-log table reservation (later steps double it). */
const ALLOC_LOG_INIT_CAP = 64;
/** An entry's ptr word marking a tombstone (0 marks an empty slot). */
const ALLOC_LOG_TOMBSTONE = -1;
/** Grow the table when used + tombstones would pass this share of capacity. */
const ALLOC_LOG_MAX_LOAD_NUM = 3;
const ALLOC_LOG_MAX_LOAD_DEN = 4;

/**
 * Base of the bump heap for the module currently being emitted (heapStart).
 * Everything below it is runtime memory — the scratch cells and the static
 * string pool with its immortal literals. The RC bookkeeping range-checks a
 * pointer against this constant in one compare: a pointer below the base
 * (including null) is not a counted heap object, so dup/drop are no-ops on
 * immortals and g_live_objects never counts them. `emitWasm` sets it before
 * emitting bodies; it runs to completion before another emit starts.
 */
let heapBase = 0;

// Fixed runtime function indices
const FN_RHO_ALLOC = 0;
const FN_RHO_DUP = 1;
const FN_RHO_DROP = 2;
const FN_RHO_ALLOC_STRING = 3;
const FN_RHO_LIVE_OBJECTS = 4;
const FN_RHO_RAW_ALLOC = 5;
const FN_RHO_WEAK_DUP = 6;
const FN_RHO_WEAK_DROP = 7;
const FN_RHO_WEAK_NEW = 8;
const FN_RHO_WEAK_UPGRADE = 9;
const FN_RHO_STR_EQ = 10;
const FN_RHO_STR_EQ_BORROW = 11;
const FN_RHO_STR_LEN = 12;
const FN_RHO_ARRAY_NEW = 13;
const FN_RHO_ARRAY_PUSH = 14;
const FN_RHO_ARRAY_POP = 15;
const FN_RHO_BYTES_NEW = 16;
const FN_RHO_BYTES_PUSH = 17;
const FN_RHO_BYTES_GET = 18;
const FN_RHO_BYTES_LEN = 19;
const FN_RHO_MAP_NEW = 20;
const FN_RHO_MAP_SET = 21;
const FN_RHO_MAP_GET = 22;
const FN_RHO_MAP_HAS = 23;
const FN_RHO_MAP_LEN = 24;
const FN_RHO_SET_NEW = 25;
const FN_RHO_SET_ADD = 26;
const FN_RHO_SET_HAS = 27;
const FN_RHO_SET_LEN = 28;
const FN_RHO_HASH = 29;
const FN_RHO_MAP_REMOVE = 30;
const FN_RHO_SET_REMOVE = 31;
const FN_RHO_SET_ELEMS = 32;
const FN_RHO_MAP_KEYS = 33;
const FN_RHO_MAP_VALUES = 34;
/** Disposal-walk helpers (see `emitRhoDropBody`): stack push and slot drop. */
const FN_RHO_DROP_PUSH = 35;
const FN_RHO_DROP_CHILD = 36;
/**
 * Bytes-key content equality for the hash tables: reads the buffer pointer
 * each Bytes object carries at +20 (a Bytes data buffer is indirect, unlike a
 * string's inline payload — see `emitRhoBytesEqBorrowBody`).
 */
const FN_RHO_BYTES_EQ_BORROW = 37;
/** `__rho_trap(kind, index, length, offset, msgPtr, msgLen)`: fill the trap record, then trap. */
const FN_RHO_TRAP = 38;
const FN_RHO_BYTES_GET_UNCHECKED = 39;
/**
 * The rich boundary's host-side allocator (see abiwrappers.ts): it hands the
 * host a string-shaped buffer for a parameter. Included only when an export
 * actually carries a rich value — a scalar-only module carries neither it
 * nor a `rho_abi_free` export (which is the runtime's own `rho_drop` under
 * its boundary name — no separate body).
 */
const FN_RHO_ABI_ALLOC = 40;
/**
 * Bulk-fill twins of the array/bytes allocations (bulkfill.ts): allocate the
 * object like `rho_array_new`/`rho_bytes_new`, then paint data[0..len*stride)
 * with ONE memory.fill of the value's low byte. Included only when a
 * recognized const-value fill loop was rewritten to one.
 */
const FN_RHO_ARRAY_FILL_NEW = 41;
const FN_RHO_ARRAY_FILL_NEW8 = 42;
const FN_RHO_ARRAY_FILL_NEW1 = 43;
const FN_RHO_BYTES_FILL_NEW = 44;
/**
 * Bytes element write (`set` builtin and the `b[i] = v` sugar, plus the
 * range-analysis-elided sites): bounds-checked `i32.store8` of the value's
 * low byte at data + index, then the receiver's release. Like the checked
 * get, most sites expand in place (the ELEMENT_ACCESS table) and the runtime
 * body catches the shapes the expander refuses.
 */
const FN_RHO_BYTES_SET = 45;
const FN_RHO_BYTES_SET_UNCHECKED = 46;
/** `Bytes.new(n)` — the preallocating constructor (checker kind bytes_new_cap). */
const FN_RHO_BYTES_NEW_CAP = 47;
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
const FN_RHO_CLASS_SIZE = 48;
const FN_RHO_CLASS_INDEX = 49;
/**
 * The composite boundary's host-side shell allocator (see abiwrappers.ts):
 * `(size, tag) -> ptr`, the ordinary `rho_alloc` handed through, included
 * and exported only when an export's signature carries one of the composite
 * kinds (`struct`, `enum`, `option`, `result` — rho_abi v1).
 */
const FN_RHO_ABI_ALLOC_OBJ = 50;
// bulkcopy.ts's bulk-region twins (appended so the existing ordinals never
// move; 51/52 because the shell allocator claimed 50 first).
const FN_RHO_BYTES_COPY = 51;
const FN_RHO_BYTES_FILL = 52;
// The preallocating collection constructors (the `Type.new(n)` sugar): the
// `rho_bytes_new_cap` object law at the array's 4-slot starter / the hash
// tables' 8-slot starter. Appended so the existing ordinals never move.
const FN_RHO_ARRAY_NEW_CAP = 53;
const FN_RHO_MAP_NEW_CAP = 54;
const FN_RHO_SET_NEW_CAP = 55;
/**
 * Bytes ordering (`<`, `<=`, `>`, `>=` — the lowerer's `collectionCmps`
 * sites): the three-way lexicographic compare the operator sites read
 * against zero. Appended so the existing ordinals never move.
 */
const FN_RHO_BYTES_CMP_BORROW = 56;
// The `Array.new(count, fill)` constructor and its heap-element twin.
const FN_RHO_ARRAY_FILL_VAL = 57;
const FN_RHO_ARRAY_FILL_VAL_H = 58;
/**
 * The debug build's shadow-stack push (`__rho_trace_push(namePtr, nameLen,
 * site)`): appends one entry — the CALLER function's pool-interned name and
 * the call site's source offset — to the linear-memory shadow stack (state
 * cells at TRACE_STACK_BASE, entries bump-reserved with doubling growth;
 * see ir.ts). Included only in a debug build, and only when some kept body
 * actually calls.
 */
const FN_RHO_TRACE_PUSH = 59;
/**
 * The alloc-log side table's helpers (see `emitRhoAllocLogPutBody` and
 * `emitRhoAllocLogRemoveBody`): appended after the trace push so the
 * existing ordinals never move. Included only in a build with the
 * allocation log on — `EmitOptions.allocLog`; a release build leaves both
 * out.
 */
const FN_RHO_ALLOCLOG_PUT = 60;
const FN_RHO_ALLOCLOG_REMOVE = 61;
/**
 * The composite-key hash-table operations (`*_c` below, appended so the
 * existing ordinals never move): the structural-key law's variants, one per
 * scalar-key twin. The key rides as ONE i32 — the heap object pointer the
 * slot stores — with its cached hash and its eq closure as two more params
 * (see emitCompositeKeyOpsDocs); the value keeps its width family, so the
 * map set/get twins carry the narrow, i64 and f64 forms and has/remove carry
 * the narrow and wide-slot-stride forms. Sets have only word slots.
 */
const FN_RHO_MAP_SET_C = 62;
const FN_RHO_MAP_SET8_C = 63;
const FN_RHO_MAP_SET8F_C = 64;
const FN_RHO_MAP_GET_C = 65;
const FN_RHO_MAP_GET8_C = 66;
const FN_RHO_MAP_GET8F_C = 67;
const FN_RHO_MAP_HAS_C = 68;
const FN_RHO_MAP_HAS8_C = 69;
const FN_RHO_MAP_REMOVE_C = 70;
const FN_RHO_MAP_REMOVE8_C = 71;
const FN_RHO_SET_ADD_C = 72;
const FN_RHO_SET_HAS_C = 73;
const FN_RHO_SET_REMOVE_C = 74;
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
const FN_RHO_GC_PUSH = 78;
const FN_RHO_GC_POP = 79;
const FN_RHO_GC_TRAILER = 80;
const FN_RHO_GC_WALK = 81;
const FN_RHO_GC_DISPOSE_ONE = 82;
const FN_RHO_GC_COLLECT = 83;
const FN_RHO_GC_RESET = 84;
const FN_RHO_GC_CHILD = 85;

/**
 * Imported functions come first in the function index space: up to the four
 * compiler-provided shims (`rho.oom` in hook mode, WASI preview1 `fd_write`
 * when it writes output, `fd_read` when it reads input, `proc_exit` when it
 * has a `main` to wrap in `_start`), then one entry per reachable `extern`
 * declaration. `emitWasm` sets this before emitting anything; it runs to
 * completion before another emit starts.
 */
let importedFuncs = 0;

/** Absolute function index of the defined function number `ord`. */
function fidx(ord: number): number {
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
let rtMap = new Int32Array(86).fill(-1); // one entry per `runtimeDefs` entry

function rt(ord: number): number {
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
function u32LebLength(n: number): number {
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
let fnRhoOom = -1;
let fnFdWrite = -1;
let fnFdRead = -1;
let fnProcExit = -1;

/**
 * The OOM reporting mode and the fixed-memory switch of the module currently
 * being emitted, read by the allocator body emitters (the grow path is
 * shared by `rho_alloc` and `rho_raw_alloc`). `emitWasm` sets both before
 * emitting anything; it runs to completion before another emit starts.
 */
let oomEmit: "trap" | "hook" = "trap";
let fixedMemoryEmit = false;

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
let overflowChecksEmit = false;

/**
 * Whether the module currently being emitted carries the alloc-log side
 * table (`EmitOptions.allocLog`): `rho_alloc` takes the site as a third
 * argument and writes (address, tag, site) into the leak-report table, the
 * disposal walk removes the entry, and the two table helpers join the
 * runtime. A build without the flag emits none of it — byte-identical to the
 * unchecked shape. `emitWasm` sets this before emitting anything; it runs to
 * completion before another emit starts.
 */
let allocLogEmit = false;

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
let dropHookIndices = new Map<number, number>();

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
const GC_REG_BYTES = 8;
/** The state word's DEAD marker: a stale, still-linked registry entry. */
const GC_STATE_DEAD = -1;
/** The state word's UNLINKED marker: the entry left the list; a reuse
 * links fresh (see the reuse law above). */
const GC_STATE_UNLINKED = -2;
/** The state word's freshly-allocated marker (see the encodings above). */
const GC_STATE_LIVE = 1;
/** Color bits of the collector's `(buffered << 2) | color` encoding. */
const GC_COLOR_WHITE = 0;
const GC_COLOR_BLACK = 1;
const GC_COLOR_GRAY = 2;
/** Record kind codes (see the table layout above). */
const GC_KIND_PLAIN = 0;
const GC_KIND_ENUM = 1;
const GC_KIND_BUILTIN = 2;
/** First work-stack reservation entry capacity (later steps double it). */
const GC_WORK_INIT_CAP = 64;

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
let gcEmit = false;
/**
 * Whether the build exports `rho_gc_collect` (`EmitOptions.cycleCollector`):
 * the collector's helpers, the scratch stack and its globals join the
 * module. Off in a reset-only build, which links the registry but carries no
 * collector.
 */
let gcCollectEmit = false;
/**
 * Absolute base address of the shape table in the static data (above the
 * string pool, 8-aligned; the data section writes it as its own segment).
 * The gc body emitters embed it as an immediate. Set only on a gc build;
 * `emitWasm` sets it before anything references it.
 */
let gcShapesBase = 0;
/**
 * The gc globals' absolute indices, assigned in `emitWasm` after the
 * stack-budget check decided the core four: g_gc_head, then — a collector
 * build only — the scratch stack's base/top/cap. -1 when the build carries
 * none.
 */
let globalGcHead = -1;
let globalGcWorkBase = -1;
let globalGcWorkTop = -1;
let globalGcWorkCap = -1;

/**
 * The OOM abort the allocator's grow path takes when linear memory cannot
 * satisfy an allocation. Hook mode calls the imported `rho.oom` (the host
 * throws `RhoOOM`); the trailing `unreachable` keeps the module valid for
 * engines whose import returns anyway. Trap mode — the default — calls
 * `__rho_trap` with kind 2 and the requested size, which fills the fixed
 * trap record and traps: no import needed, and any host can read the record
 * from the exported memory after the trap. An allocation has no message,
 * so the record's msgPtr/msgLen words stay 0.
 */
function emitOomAbort(w: ByteWriter, sizeL: number): void {
  if (oomEmit === "hook") {
    w.byte(OP_CALL).u32(fnRhoOom);
    w.byte(OP_UNREACHABLE);
  } else {
    w.byte(OP_I32_CONST).s32(TRAP_KIND_OOM);
    w.byte(OP_LOCAL_GET).u32(sizeL);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  }
}

// String payload, after the header and the type tag: length, capacity, then
// the UTF-8 bytes. The capacity word doubles as the carrier of the ASCII
// flag: bit 31 (STR_ASCII_FLAG) reads 1 exactly when the string's bytes are
// all below 0x80, which makes the character index equal the byte index and
// charAt / charsCount / chars skip the UTF-8 decode walk. The flag is part
// of the stored word, so every read of a string's capacity masks it
// (STR_CAP_MASK) and every construction site maintains it — an all-ASCII
// site stores it set, anything else leaves it clear (false is always sound;
// see each constructor below). A capacity of 2^31 or more cannot be
// allocated (the `STR_DATA + cap` request itself overflows the i32 size), so
// bit 31 of the word is always the flag, never capacity data.
const STR_LEN = 12;
const STR_CAP = 16;
const STR_DATA = 20;
/** Bit 31 of the capacity word: the string's bytes are all ASCII. */
const STR_ASCII_FLAG = -0x80000000;
/** The capacity bits under the flag: what `STR_CAP` stores as a size. */
const STR_CAP_MASK = 0x7fffffff;

// Static pool objects (string literals) carry the strong-rc sentinel
// IMMORTAL_RC (0x7fffffff, see lower.ts) instead of a count: the RC
// bookkeeping treats them as immortal by address range (see
// emitNotHeapObject), so nothing ever frees one, in-place concat's
// `strong_rc == 1` test can never pick one, and g_live_objects never
// counts them.

// Scratch cells in the reserved low memory (below STRING_POOL_BASE), only live
// between a call into the module and the host call it makes.
const SCRATCH_BASE = 32;
/** An iovec: pointer, then length. Used by fd_write and by fd_read refills. */
const SCRATCH_IOV = SCRATCH_BASE;
/** Count fd_write reported writing, or fd_read reported reading. */
const SCRATCH_NWRITTEN = SCRATCH_BASE + 8;
const SCRATCH_BYTE = SCRATCH_BASE + 12;
/**
 * Eight bytes holding a raw (non-string) hash-table key while it is hashed.
 * Above the float formatter's bignum scratch, below the string pool; used only
 * inside a single hash-table runtime call, so it never clashes with printing.
 */
const SCRATCH_KEY = 2048;
/**
 * Where the direct print helpers (`rho_print_i32` and friends) lay out their
 * bytes: up to 20 digits plus a sign for an i64, or 4 UTF-8 bytes for a char,
 * then the optional newline — one contiguous run for one fd_write. Above the
 * hash-table key staging, below the stdin queue state; used only between a
 * call into the module and the host call it makes, like the stdio scratch.
 */
const SCRATCH_PRINT = 2056;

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
const INPUT_LEN = 2560; /** u32: bytes in the buffer not consumed yet. */
const INPUT_EOF = 2564; /** u32: 1 once fd_read reported end of input. */
const INPUT_BUF = 2688; /** the buffered bytes themselves. */
/** Bytes a single fd_read refill may take; larger lines are spilled. */
const INPUT_BUF_CAP = 1024;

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
const HT_LEN = 12;
const HT_CAP = 16;
const HT_DATA = 20;
const HT_USED = 24;
/** Byte size of one hash-table slot, stored in the object at HT_SLOT_SIZE_FIELD. */
const HT_SLOT_SIZE_FIELD = 28;
/**
 * Modification counter: every counted mutation (a map `set` — insert or
 * overwrite — an `add` of a NEW element, a removal of a present key) adds one.
 * A `for` loop over the table records the counter at entry and traps when a
 * later check reads a different value — the fail-fast Java rule (see
 * TRAP_KIND_MAP_MUTATED in ir.ts). Add of an existing element, removal of an
 * absent key and every read leave it alone, so they never trip a loop.
 */
const HT_MOD = 32;
/**
 * Pointer to the control-BYTE array, one byte per slot beside the slot
 * array: 0x00 = empty (a fresh array is zero-filled, so initialization is
 * free), HT_CTRL_TOMB (0x01) = tombstone, occupied = `HT_CTRL_OCC |
 * (hash >>> 25)` — the hash's top seven bits with the top bit forced set.
 * An occupied byte is then always 0x80..0xff, so it is never 0x00 and never
 * the tombstone's 0x01, and every probe step classifies its slot with one
 * byte load before any slot-array access.
 */
const HT_CTRLS = 36;
/** Byte size of a Map/Set object (header + type tag + seven payload words). */
const HT_OBJ_SIZE = 40;
/** Initial slot count and its byte size (16 bytes per slot). */
const HT_INIT_CAP = 8;
/** Slot layout. */
const HT_SLOT_SIZE = 16;
const HT_SLOT_CTRL = 0;
const HT_SLOT_KEY = 4;
const HT_SLOT_VAL = 12;
/** Slot size when the map value is an 8-byte scalar (i64 or f64). */
const HT_SLOT_SIZE8 = 24;
/** Control values below this are the empty/tombstone sentinels. */
const HT_CTRL_LIVE = 2;
/** The control-byte marks: occupied bytes carry HT_CTRL_OCC | (hash >>> 25). */
const HT_CTRL_OCC = 0x80;
const HT_CTRL_TOMB = 0x01;
/** The free-list's minimum class: blocks below 16 bytes cannot be recycled. */
const HT_GROUP = 16;
/**
 * Control-array length for a table of `cap` slots: `max(cap, 16)`. The
 * starter 8-slot table's array is 16 bytes so its stated class exists (an
 * 8-byte block could never be free-listed back); the pad bytes stay 0x00
 * (empty) forever and the walk never reads past `cap`.
 */
function htCtrlBytes(cap: number): number {
  return cap < HT_GROUP ? HT_GROUP : cap;
}
/** Grow when (used + 1) * 4 > cap * HT_LOAD_NUM... i.e. used >= 0.75 * cap. */
const HT_LOAD_FACTOR_NUM = 3;
const HT_LOAD_FACTOR_DEN = 4;

interface FuncTypeSig {
  params: number[];
  results: number[];
}

function loadOp(wasm: WasmVal): { op: number; align: number } {
  switch (wasm) {
    case "i32":
      return { op: OP_I32_LOAD, align: 2 };
    case "i64":
      return { op: OP_I64_LOAD, align: 3 };
    case "f32":
      return { op: OP_F32_LOAD, align: 2 };
    case "f64":
      return { op: OP_F64_LOAD, align: 3 };
    // v128 values never load through the scalar slot law (V128 is refused
    // inside heap objects); the SIMD window loads emit their own opcode.
    case "v128":
      throw new Error("internal: no scalar load for v128");
  }
}

function storeOp(wasm: WasmVal): { op: number; align: number } {
  switch (wasm) {
    case "i32":
      return { op: OP_I32_STORE, align: 2 };
    case "i64":
      return { op: OP_I64_STORE, align: 3 };
    case "f32":
      return { op: OP_F32_STORE, align: 2 };
    case "f64":
      return { op: OP_F64_STORE, align: 3 };
    case "v128":
      throw new Error("internal: no scalar store for v128");
  }
}

function binOpOpcode(op: IrBinOp, wasm: WasmVal): number {
  if (wasm === "i32") {
    switch (op) {
      case "add": return OP_I32_ADD;
      case "sub": return OP_I32_SUB;
      case "mul": return OP_I32_MUL;
      case "div": return OP_I32_DIV_S;
      case "rem": return OP_I32_REM_S;
      case "and": return OP_I32_AND;
      case "or": return OP_I32_OR;
      case "xor": return OP_I32_XOR;
      case "shl": return OP_I32_SHL;
      case "shr_s": return OP_I32_SHR_S;
      case "shr_u": return OP_I32_SHR_U;
      case "rotl": return OP_I32_ROTL;
      case "rotr": return OP_I32_ROTR;
      case "udiv": return OP_I32_DIV_U;
      case "urem": return OP_I32_REM_U;
      case "eq": return OP_I32_EQ;
      case "ne": return OP_I32_NE;
      case "lt": return OP_I32_LT_S;
      case "le": return OP_I32_LE_S;
      case "gt": return OP_I32_GT_S;
      case "ge": return OP_I32_GE_S;
      case "lt_u": return OP_I32_LT_U;
      case "le_u": return OP_I32_LE_U;
      case "gt_u": return OP_I32_GT_U;
      case "ge_u": return OP_I32_GE_U;
      default: return OP_UNREACHABLE; // unreachable (typechecked): float-only operators
    }
  }
  if (wasm === "i64") {
    switch (op) {
      case "add": return OP_I64_ADD;
      case "sub": return OP_I64_SUB;
      case "mul": return OP_I64_MUL;
      case "div": return OP_I64_DIV_S;
      case "rem": return OP_I64_REM_S;
      case "and": return OP_I64_AND;
      case "or": return OP_I64_OR;
      case "xor": return OP_I64_XOR;
      case "shl": return OP_I64_SHL;
      case "shr_s": return OP_I64_SHR_S;
      case "shr_u": return OP_I64_SHR_U;
      case "rotl": return OP_I64_ROTL;
      case "rotr": return OP_I64_ROTR;
      case "udiv": return OP_I64_DIV_U;
      case "urem": return OP_I64_REM_U;
      case "eq": return OP_I64_EQ;
      case "ne": return OP_I64_NE;
      case "lt": return OP_I64_LT_S;
      case "le": return OP_I64_LE_S;
      case "gt": return OP_I64_GT_S;
      case "ge": return OP_I64_GE_S;
      case "lt_u": return OP_I64_LT_U;
      case "le_u": return OP_I64_LE_U;
      case "gt_u": return OP_I64_GT_U;
      case "ge_u": return OP_I64_GE_U;
      default: return OP_UNREACHABLE; // unreachable (typechecked): float-only operators
    }
  }
  if (wasm === "f32") {
    switch (op) {
      case "add": return OP_F32_ADD;
      case "sub": return OP_F32_SUB;
      case "mul": return OP_F32_MUL;
      case "div": return OP_F32_DIV;
      case "rem": return OP_F32_DIV; // unreachable (typechecked)
      case "fmin": return OP_F32_MIN;
      case "fmax": return OP_F32_MAX;
      case "copysign": return OP_F32_COPYSIGN;
      case "eq": return OP_F32_EQ;
      case "ne": return OP_F32_NE;
      case "lt": return OP_F32_LT;
      case "le": return OP_F32_LE;
      case "gt": return OP_F32_GT;
      case "ge": return OP_F32_GE;
      default: return OP_UNREACHABLE; // unreachable (typechecked): integer-only operators
    }
  }
  switch (op) {
    case "add": return OP_F64_ADD;
    case "sub": return OP_F64_SUB;
    case "mul": return OP_F64_MUL;
    case "div": return OP_F64_DIV;
    case "rem": return OP_F64_DIV; // unreachable (typechecked)
    case "fmin": return OP_F64_MIN;
    case "fmax": return OP_F64_MAX;
    case "copysign": return OP_F64_COPYSIGN;
    case "eq": return OP_F64_EQ;
    case "ne": return OP_F64_NE;
    case "lt": return OP_F64_LT;
    case "le": return OP_F64_LE;
    case "gt": return OP_F64_GT;
    case "ge": return OP_F64_GE;
    default: return OP_UNREACHABLE; // unreachable (typechecked): integer-only operators
  }
}

class TypeTable {
  readonly sigs: FuncTypeSig[] = [];
  private readonly keyToIndex = new Map<string, number>();

  intern(params: number[], results: number[]): number {
    const key = `${params.join(",")}=>${results.join(",")}`;
    const existing = this.keyToIndex.get(key);
    if (existing !== undefined) return existing;
    const idx = this.sigs.length;
    this.sigs.push({ params, results });
    this.keyToIndex.set(key, idx);
    return idx;
  }
}

function encodeLocals(localTypes: number[]): Uint8Array {
  // Run-length encode local declarations as (count, valtype) groups.
  const groups: { count: number; type: number }[] = [];
  for (const t of localTypes) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.type === t) {
      last.count++;
    } else {
      groups.push({ count: 1, type: t });
    }
  }
  const w = new ByteWriter();
  w.u32(groups.length);
  for (const g of groups) {
    w.u32(g.count).byte(g.type);
  }
  return w.bytes;
}

// ---------------------------------------------------------------------------
// Size-class free lists.
//
// The reuse law: every block whose strong AND weak reference counts reach
// zero is recycled instead of being left to the bump pointer. A block's class
// is the smallest class size >= max(8-aligned request size, 16) bytes. Small
// requests get a fine band — 8-byte steps 16..56, 16-byte steps 64..128, then
// 160/192/224 (classes 0..13) — because strings above all (request
// `align8(20 + len)`) hit every 8-aligned size and paid up to ~49% rounding
// waste at each power-of-two class top; 256 B and above the steps are the
// powers of two (classes 14..31, 256 B..32 MiB), where doubling growth makes
// the coarse steps free. The per-class lists are singly linked through the
// block's own first word and served LIFO, so identical programs reuse memory
// identically. Allocation pops the exact class only — a request never takes a
// block from a larger class (larger blocks stay on their lists; the
// retained-but-unmatched slack is the documented cost of no splitting). A
// popped block's payload is zeroed before reuse, exactly like a fresh bump
// allocation, so stale bytes are never observable.
//
// Capacity law: a BUMP allocation reserves its full class size (the bump
// pointer advances classSize bytes), so every block's capacity equals its
// class size and a pop from the request's class always fits the request.
// Every classification runs through ONE index law (the `emitSizeClassIndex`
// ladder below, mirrored by `__rho_class_index`) and its inverse
// (`__rho_class_size`), so a stated size and the reservation it rode in with
// always land in the same class — the fine band's uneven steps are exactly
// where a hand-rolled `1 << (idx + 4)` would silently diverge from the
// ladder. Requests of 32 MiB and up are outside the table: they skip the pop,
// bump their exact size, and — since the push side also refuses idx >= 32 —
// are simply abandoned at drop, never misclassified.
//
// Raw buffers (`rho_raw_alloc`) share the same table. Their sizes ride the
// call sites: the realloc sites (array/bytes push growth, hash-table growth)
// push the old buffer with its exact byte size; the drop walk pushes array
// and hash-table buffers from the object's cap field. Array buffers whose
// slot width the drop walk cannot know (wide scalar arrays carry no width
// tag) are pushed understated at cap*4 — safe, because a block is only ever
// placed in a class at or below its true capacity, never above. Byte-packed
// arrays cannot share that tag (cap*4 would OVERstate cap*1, a class above
// the block's true capacity), so they carry ARRAY_BYTE_TYPE_TAG and the walk
// pushes their buffers at cap*1. Buffers under the 16-byte minimum class (the
// initial Bytes and byte-array starters) are abandoned.
//
// `__rho_live_objects` stays the count of allocated-but-not-yet-recycled
// blocks: `rho_alloc` increments it (bump or pop alike) and it is decremented
// exactly when a block is pushed to a free list, in `rho_drop` or
// `rho_weak_drop` — whichever of the last strong/weak reference dies second.
// A block reachable through a `weak[T]` reference (strong 0, weak > 0) has
// had its contents disposed but stays addressable, so it is not recycled
// until its weak count drops too. Exit-time leak checks (`__rho_live_objects
// === 0`) keep their meaning unchanged.
// ---------------------------------------------------------------------------

/**
 * Compute the free-list class index of the byte size in `sizeLocal` into
 * `idxLocal`: the smallest class size >= max(size, 16) in the fine band
 * (8-byte steps 16..56, 16-byte steps 64..128, then 160/192/224), or the
 * smallest power of two in (128, 32 MiB] above. An index of 32+ means
 * unclassifiable (outside the table); sub-16 sizes ride the minimum class.
 * The hot allocators inline this ladder; every cold push site calls it
 * through the `__rho_class_index` helper, and the bump paths invert it
 * through `__rho_class_size` — three bodies, one law.
 */
function emitSizeClassIndex(w: ByteWriter, sizeLocal: number, idxLocal: number): void {
  // Bands: sizes 1..56 -> (size - 9) >> 3 clamped at 0 (classes 0..5);
  // 57..128 -> 3 + (size - 1) >> 4 (classes 6..10); 129..256 -> 7 +
  // (size - 1) >> 5 (classes 11..14); above 256 -> 38 - clz(size - 1)
  // (classes 15..31, then 32 = unclassifiable at 32 MiB and up).
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(56);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(128);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(256);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // 32 - clz(size - 1) - 4 + 10 = 38 - clz(size - 1): the power-of-two
  // band shifted onto classes 15.. (the constant rides first: i32.sub is
  // first - second).
  w.byte(OP_I32_CONST).s32(38);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CLZ);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_SET).u32(idxLocal);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(7);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(5);
  w.byte(OP_I32_SHR_U);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(idxLocal);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_SHR_U);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(idxLocal);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  // (size - 9) >> 3 is negative below size 9 (the arithmetic shift keeps
  // the sign); clamp at 0 so every sub-16 request rides the minimum class.
  w.byte(OP_LOCAL_GET).u32(sizeLocal);
  w.byte(OP_I32_CONST).s32(9);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_SHR_S);
  w.byte(OP_LOCAL_TEE).u32(idxLocal);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(idxLocal);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * Emit the body of `__rho_class_size(idx: i32) -> i32`: the inverse of the
 * class ladder — 16 + idx*8 in the 8-step band, 64 + (idx-6)*16 in the
 * 16-step one, 160 + (idx-11)*32 for 160/192/224, then 1 << (idx - 6) for
 * the powers of two from 256 B (class 14) to 32 MiB (class 31).
 */
function emitClassSizeBody(w: ByteWriter): void {
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(6);
  w.byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_I32_CONST).s32(16);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(11);
  w.byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_I32_CONST).s32(64);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(6);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(14);
  w.byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_I32_CONST).s32(160);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(11);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(5);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(6);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_SHL);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
}

/** Emit `__rho_class_size(idx: i32) -> i32` (see `emitClassSizeBody`). */
function emitRhoClassSizeBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  emitClassSizeBody(w);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `__rho_class_index(size: i32) -> i32` (the shared ladder, cold copy). */
function emitRhoClassIndexBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  emitSizeClassIndex(w, 0, 0); // the param doubles as the scratch local
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The free-list head table a block recycles through: the reserved region's
 * table for OBJECT blocks, and — a gc build only (`EmitOptions
 * .cycleCollector` / `heapReset`) — the static `gcRawHeads` region for raw
 * collection buffers (see the FREE_HEADS comment for why the teams never
 * mix). Every non-gc build answers the one shared table at both calls.
 */
function freeListHeadsBase(raw: boolean): number {
  return raw && gcEmit ? gcRawHeads : FREE_HEADS;
}

/** Address of the head word of the class `idxLocal` free list, into `headLocal`. */
function emitFreeListHeadAddr(w: ByteWriter, idxLocal: number, headLocal: number, raw = false): void {
  w.byte(OP_I32_CONST).s32(freeListHeadsBase(raw));
  w.byte(OP_LOCAL_GET).u32(idxLocal);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(headLocal);
}

/**
 * Push the block at `ptrLocal` onto its class free list, using `idxLocal` and
 * `headLocal` as scratch. The size in `sizeLocal` must be the block's true
 * byte capacity or below it (call sites guarantee the stated class never
 * overstates the block); the classification calls the shared `__rho_class_size`
 * twin `__rho_class_index`, so a stated size always lands in the class its
 * bump reservation used. The block's first word becomes the list link; the
 * caller must not need it afterwards. Sizes beyond the table's top class
 * cannot be classified (and cannot have been allocated from a table-backed
 * block anyway), so the push is skipped — the block is abandoned like a
 * bump-only allocation. `raw` picks the raw buffers' table in a gc build
 * (see `freeListHeadsBase`).
 */
function emitFreeListPush(w: ByteWriter, ptrL: number, sizeL: number, idxL: number, headL: number, raw = false): void {
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
  w.byte(OP_LOCAL_SET).u32(idxL);
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitFreeListHeadAddr(w, idxL, headL, raw);
  // *(ptr) = head (the link to the previous top); head = ptr
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(headL);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(headL);
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
}

/**
 * Pop the class `idxLocal` free list (already computed inline by the hot
 * allocators) into `ptrLocal` (0 when the class is empty or unclassifiable),
 * using `headLocal` as scratch. The caller advances the head itself, after it
 * has read the link out of the popped block. `raw` picks the raw buffers'
 * table in a gc build (see `freeListHeadsBase`).
 */
function emitFreeListPopKnownIdx(w: ByteWriter, idxL: number, ptrL: number, headL: number, raw = false): void {
  // ptr = idx < FREE_LIST_CLASSES ? head[idx] : 0
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  emitFreeListHeadAddr(w, idxL, headL, raw);
  w.byte(OP_LOCAL_GET).u32(headL);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(ptrL);
}

/**
 * Emit the zeroing shared by the free-list hit and the bump path: zero
 * [ptr, ptr + size), using `curL`/`endL` as scratch. Small sizes run through
 * the word loop: on V8 a `memory.fill` builtin call costs more than the
 * handful of iterations it would replace, while large fills (big buffers,
 * table growth) win big.
 */
function emitZeroRange(w: ByteWriter, ptrL: number, sizeL: number, curL: number, endL: number): void {
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_I32_CONST).s32(RT_BULK_FILL_MIN);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(ptrL); // dst = ptr
  w.byte(OP_I32_CONST).s32(0); // value
  w.byte(OP_LOCAL_GET).u32(sizeL); // len
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_FILL).byte(0x00); // memory 0
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_LOCAL_SET).u32(curL);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(curL);
  w.byte(OP_LOCAL_GET).u32(endL);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(curL);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(curL);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(curL);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * Emit the counted-allocation tail shared by the free-list hit and the bump
 * path: write the RC header and type tag, increment `g_live_objects`, file
 * the allocation in the leak-report side table (an alloc-log build only;
 * `siteL` is the local holding the site argument), and leave the pointer on
 * the stack. A gc build passes `classSizeL` — the local holding the block's
 * reserved capacity — for the registry link (see the registry section's
 * reuse law).
 */
function emitRcHeaderTail(w: ByteWriter, ptrL: number, typeIdL: number, siteL: number, classSizeL?: number): void {
  // Header: strong_rc = 1 (+0), weak_rc = 0 (+4), type_tag = typeId (+8).
  // Enums pass the tag word pre-packed — typeId | (variant << 16) — from the
  // allocEnum site; every other kind passes its plain type id.
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_STORE).u32(2).u32(4);

  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(typeIdL);
  w.byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);

  // g_live_objects += 1
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);

  // alloc-log: (ptr, tag, site) -> the side table (a release build: nothing)
  emitAllocLogPutCall(w, ptrL, typeIdL, siteL);

  // gc build: register the block through its class-end trailer
  // (t = ptr + classSize - 8). The state word carries the reuse law's
  // evidence: DEAD means the block's stale entry is still linked — RESUME it
  // in place (state := LIVE; the link word and the head are untouched, the
  // block appears exactly once at its old position). Anything else — zero
  // virgin memory or UNLINKED from a past collect — links fresh at the head.
  // The fresh link's state starts at LIVE: between collects it is
  // meaningless (the collector's first pass overwrites it), and a Drop
  // hook's mid-collect allocation reads as live so it sits out the current
  // pass.
  if (gcEmit && classSizeL !== undefined) {
    // t = ptr + (classSize - GC_REG_BYTES); st = *(t + 4)
    w.byte(OP_LOCAL_GET).u32(ptrL);
    w.byte(OP_LOCAL_GET).u32(classSizeL);
    w.byte(OP_I32_CONST).s32(-GC_REG_BYTES);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_TEE).u32(classSizeL); // t rides the spent classSize local
    w.byte(OP_I32_LOAD).u32(2).u32(4);
    // if st == DEAD: *(t + 4) = LIVE; return ptr (the resumed branch)
    w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(classSizeL);
    w.byte(OP_I32_CONST).s32(GC_STATE_LIVE);
    w.byte(OP_I32_STORE).u32(2).u32(4);
    w.byte(OP_ELSE);
    // fresh link: *(t) = g_gc_head; *(t + 4) = LIVE; g_gc_head = ptr
    w.byte(OP_LOCAL_GET).u32(classSizeL);
    w.byte(OP_GLOBAL_GET).u32(globalGcHead);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_LOCAL_GET).u32(classSizeL);
    w.byte(OP_I32_CONST).s32(GC_STATE_LIVE);
    w.byte(OP_I32_STORE).u32(2).u32(4);
    w.byte(OP_LOCAL_GET).u32(ptrL);
    w.byte(OP_GLOBAL_SET).u32(globalGcHead);
    w.byte(OP_END);
  }

  // return ptr
  w.byte(OP_LOCAL_GET).u32(ptrL);
}

/**
 * Emit the bump-allocation middle of `rho_alloc`/`rho_raw_alloc`: advance the
 * bump pointer from `ptrL` by `sizeL` bytes, growing linear memory
 * geometrically when `newEnd` (in `endL`) exceeds it, and install the new bump
 * pointer. The grow delta is the pages still short plus half the current size
 * plus one, so repeated small allocations amortize into large, cheap grows
 * instead of one page per call; a refused grow takes the OOM abort (see
 * `emitOomAbort` — the trap record in trap mode, the `rho.oom` import in hook
 * mode). In fixed-size mode no grow runs at all: the memory section pins the
 * maximum at the initial size, so a `newEnd` past it is the OOM abort
 * directly.
 */
function emitBumpPath(w: ByteWriter, ptrL: number, sizeL: number, endL: number): void {
  // newEnd = ptr + size
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_HEAP_PTR);
  w.byte(OP_LOCAL_TEE).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(sizeL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(endL);

  if (fixedMemoryEmit) {
    // newEnd past the fixed reservation is the abort; memory.grow never runs.
    w.byte(OP_LOCAL_GET).u32(endL);
    w.byte(OP_MEMORY_SIZE).byte(0x00);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHL);
    w.byte(OP_I32_GT_U);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitOomAbort(w, sizeL);
    w.byte(OP_END);
  } else {
    w.byte(OP_BLOCK).byte(BLOCK_VOID);
    w.byte(OP_LOOP).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(endL);
    w.byte(OP_MEMORY_SIZE).byte(0x00);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHL);
    w.byte(OP_I32_GT_U);
    w.byte(OP_I32_EQZ);
    w.byte(OP_BR_IF).u32(1); // break if enough memory
    // delta = ((newEnd - (memory.size << 16)) + 65535) >> 16 — pages still short
    w.byte(OP_LOCAL_GET).u32(endL);
    w.byte(OP_MEMORY_SIZE).byte(0x00);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHL);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_CONST).s32(65535);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHR_U);
    // + memory.size / 2 + 1
    w.byte(OP_MEMORY_SIZE).byte(0x00);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_SHR_U);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_ADD);
    w.byte(OP_MEMORY_GROW).byte(0x00);
    w.byte(OP_I32_CONST).s32(-1);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitOomAbort(w, sizeL);
    w.byte(OP_END);
    w.byte(OP_BR).u32(0);
    w.byte(OP_END);
    w.byte(OP_END);
  }

  // g_heap_ptr = newEnd
  w.byte(OP_LOCAL_GET).u32(endL);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_HEAP_PTR);
}

/**
 * Emit `rho_alloc(size: i32, typeId: i32) -> i32` — with the allocation site
 * as a third argument in an alloc-log build (`EmitOptions.allocLog`; the
 * emitter appends the argument at every call site, 0 where the call comes
 * from a shared runtime helper with no source site of its own):
 * Allocates `size` bytes (8-byte aligned) — popping a zeroed block from the
 * size-class free list when one is free, bumping (and growing linear memory
 * geometrically if needed) otherwise — initializes the 8-byte RC header
 * (`strong_rc = 1`, `weak_rc = 0`) and `type_tag`, zeros the payload, and
 * increments `g_live_objects`. The alloc-log tail also files the block in
 * the leak-report side table (see the section comment on the helpers). The
 * bump path reserves the FULL class size (see the free-list law), so every
 * block's capacity is its class size and a pop from the request's class
 * always fits. A gc build appends the registry trailer's eight bytes to the
 * request (the class math sees the grown shape), stops the zero range eight
 * bytes short of the class end (the trailer keeps its previous life's state
 * word — the reuse law's evidence), and registers the block through its
 * class-end trailer (resume in place, or link fresh — see the registry
 * section).
 */
function emitRhoAllocBody(): Uint8Array {
  // params: 0 = size, 1 = typeId (2 = site in an alloc-log build)
  // locals: 2/3 = alignedSize, 3/4 = ptr, 4/5 = newEnd, 5/6 = cur,
  //         6/7 = class idx, 7/8 = head addr, 8/9 = classSize — shifted by
  //         one in the alloc-log build, whose third param occupies local 2
  const siteL = 2; // the site param's local index (used only when allocLogEmit)
  const base = allocLogEmit ? 3 : 2; // first scratch local: 2 in a release, 3 with the site param
  const w = new ByteWriter();
  w.raw(encodeLocals(allocLogEmit
    ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]
    : [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // alignedSize = (size + 7) & ~7 — a gc build appends the registry trailer's
  // eight bytes (GC_REG_BYTES): the class math, the bump path and the zero
  // range below all see the grown request, so the block's capacity covers
  // payload + trailer exactly like it covers payload alone in a plain build.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(7);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(-8);
  w.byte(OP_I32_AND);
  if (gcEmit) {
    w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
    w.byte(OP_I32_ADD);
  }
  w.byte(OP_LOCAL_SET).u32(base);

  // classSize = the block's reserved capacity: idx < 32 ? __rho_class_size(idx)
  // (the class size itself) : alignedSize (oversized requests skip the free
  // list entirely, so they keep their exact size and bump exactly).
  emitSizeClassIndex(w, base, base + 4);
  w.byte(OP_LOCAL_GET).u32(base + 4);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_LOCAL_GET).u32(base + 4);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(base);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(base + 6);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  // Free-list fast path: ptr = head[class(alignedSize)]; when non-zero the
  // head advances past it and the bump path is skipped.
  emitFreeListPopKnownIdx(w, base + 4, base + 1, base + 5);
  w.byte(OP_LOCAL_GET).u32(base + 1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // head[class] = *(ptr): unlink the popped block.
  w.byte(OP_LOCAL_GET).u32(base + 5);
  w.byte(OP_LOCAL_GET).u32(base + 1);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_BR).u32(1); // leave the block with ptr set
  w.byte(OP_END);

  // Bump path: ptr = g_heap_ptr; grow as needed; g_heap_ptr = newEnd. The
  // bump advances by classSize, so the fresh block also fits its class.
  emitBumpPath(w, base + 1, base + 6, base + 2);
  w.byte(OP_END); // end $block

  // Zero + header + live count (+ alloc-log put, + gc link) + return (shared
  // by both paths; ptr in base+1, end bound in base+2 for the word loop). A
  // gc build zeroes ptr + (classSize - 8) bytes — the class-end trailer's
  // words keep their previous life's values, which is exactly the reuse
  // law's evidence (see the registry section); the alignedSize local is
  // spent by then and becomes the zero length.
  if (gcEmit) {
    w.byte(OP_LOCAL_GET).u32(base + 6);
    w.byte(OP_I32_CONST).s32(-GC_REG_BYTES);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_SET).u32(base); // zeroLen = classSize - 8
    w.byte(OP_LOCAL_GET).u32(base + 1);
    w.byte(OP_LOCAL_GET).u32(base);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_SET).u32(base + 2);
  } else {
    w.byte(OP_LOCAL_GET).u32(base + 1);
    w.byte(OP_LOCAL_GET).u32(base);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_SET).u32(base + 2);
  }
  emitZeroRange(w, base + 1, base, base + 3, base + 2);
  emitRcHeaderTail(w, base + 1, 1, siteL, gcEmit ? base + 6 : undefined);
  w.byte(OP_END);
  return w.bytes;
}


/**
 * Emit `rho_dup(ptr: i32)`: null-safe increment of `strong_rc` at `ptr + 0`.
 */
/** The RC guard: true (on the stack) when `ptr` is not a counted heap object —
 * null, runtime scratch, or a static immortal pool object. */
function emitNotHeapObject(w: ByteWriter, ptr: number): void {
  w.byte(OP_LOCAL_GET).u32(ptr);
  w.byte(OP_I32_CONST).s32(heapBase);
  w.byte(OP_I32_LT_U);
}


function emitRhoDupBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));

  // Static immortals (and null) are shared without touching the count.
  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // *(ptr + 0) = *(ptr + 0) + 1
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_END);
  return w.bytes;
}

/**
 * Inside the `rho_drop` disposal walk (`ptrL` = collection pointer local;
 * locals 4 = i, 5 = cap, 6 = dataPtr, 7 = slotAddr): emit a loop over every
 * hash-table slot, dropping the key and/or value word of each live slot.
 * Control words 0 and 1 mark empty slots and tombstones, which hold nothing
 * to release. The slot stride is read from the object (+28): a map whose
 * value is an i64 or f64 lays its slots out at 24 bytes, and the type tag
 * does not carry that bit. Owned slots go through `__rho_drop_child`, so a
 * dying child queues on the walk stack instead of recursing.
 */
function emitDropHashTableSlots(w: ByteWriter, ptrL: number, dropKey: boolean, dropValue: boolean): void {
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_DATA).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  // slotAddr = dataPtr + i * slotSize (16, or 24 for wide-value maps)
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_SIZE_FIELD).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  // if *(slotAddr) > 1 (unsigned): drop key and/or value
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  if (dropKey) {
    w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
  }
  if (dropValue) {
    w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
  }
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
}

/**
 * Emit the free-list push of a dropped collection's raw buffer, reading cap,
 * data pointer and (for hash tables) the slot stride off the dying object at
 * `ptrL`. `mulL` receives the byte size; `idxL`/`headL` are push scratch. Used
 * by the drop walk, so the buffer's block leaves the heap during disposal,
 * before the object block itself is pushed (the object's own push happens
 * last, at the end of the walk iteration, after its children are disposed).
 */
function emitDropBufferPush(w: ByteWriter, ptrL: number, stride: number | null, mulL: number, idxL: number, headL: number): void {
  // cap = *(ptr + 16); data = *(ptr + 20)
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(6);
  if (stride === null) {
    // Hash tables carry their slot size at +28 (16, or 24 for wide values).
    w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_SIZE_FIELD).byte(OP_LOCAL_SET).u32(7);
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(mulL);
  } else {
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(mulL);
  }
  emitFreeListPush(w, 6, mulL, idxL, headL, true); // a raw buffer (a gc build: the raw table)
}

/**
 * The hash-table disposal's second push: the control-byte array at HT_CTRLS,
 * stated at its exact allocation length `htCtrlBytes(cap)` so the block lands
 * back on the class it came from (locals 5 = cap, 6 = data, 7 = length
 * scratch — all dead after the slot-array push at every call site).
 */
function emitDropCtrlPush(w: ByteWriter, ptrL: number, idxL: number, headL: number): void {
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(HT_CTRLS).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_I32_GE_U).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(7);
  emitFreeListPush(w, 6, 7, idxL, headL);
}

/**
 * Emit `__rho_drop_push(entry: i32)`: push one entry onto the disposal walk's
 * stack. The entry packs the dying block's pointer with bit 0 = its
 * "weakly reachable at death" flag (pointers are 8-aligned, so the bit is
 * free). The stack's base / top / capacity cells sit in the reserved runtime
 * region (DROP_STACK_BASE); the entries live in a bump-reserved heap region
 * that grows by doubling. The reservation is a raw advance of the bump
 * pointer — never `rho_alloc`, whose free-list pop could hand a pending
 * walk's memory to an allocation. On exhaustion the region moves to a fresh
 * bump block twice the size and the live entries are copied; a refused
 * memory grow reports OOM through the imported `rho.oom`, like the
 * allocator's bump path. The region is kept after the walk (the top cell
 * returns to 0), so repeated deep drops reuse the same reservation.
 */
function emitRhoDropPushBody(): Uint8Array {
  // param: 0 = entry
  // locals: 1 = top, 2 = cap, 3 = newCap, 4 = newBase, 5 = newEnd, 6 = newBytes
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_I32_CONST).s32(DROP_STACK_CAP).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(2);

  // Fast path: top < cap — store at base + top*4 and bump the top.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Grow: newCap = cap == 0 ? 64 : cap * 2; newBytes = newCap * 4.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(DROP_STACK_INIT_CAP).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(6);

  // newBase = g_heap_ptr; grow memory as needed; g_heap_ptr = newBase + newBytes.
  emitBumpPath(w, 4, 6, 5);

  // Move the live entries (a first reservation has none).
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4); // dst = newBase
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0); // src = old base
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL); // len = top * 4
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);

  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_CAP).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(0);

  // Store the entry at the new base and bump the top (as in the fast path).
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_END);
  return w.bytes;
}

// ---------------------------------------------------------------------------
// The alloc-log side table: the leak report's window on the heap. A module
// built with `EmitOptions.allocLog` records every `rho_alloc` in an open-
// addressing hash set keyed by the block's address — one entry of three
// words (address, type tag, allocation-site offset; ALLOC_LOG_ENTRY_SIZE
// bytes) — and removes the entry when the disposal walk recycles the block,
// so the table's live entries are exactly the objects the exit-time leak
// counter (`__rho_live_objects`) counts.
//
// The table rides in the bump heap beside the objects: the entry array is
// bump-reserved (never freed, like the drop stack) and rehash-grows by
// doubling when the load would pass 3/4. Its law rests on two facts the
// allocator already guarantees:
//
// - bump-reserved memory is zero: nothing is ever written above g_heap_ptr,
//   so a freshly reserved capacity is an all-empty table without a wipe;
// - addresses are unique among live entries: a block re-entering the table
//   always went through the free list, and the free-list push removed its
//   old entry first, so `put` never has to update a key in place (it still
//   does, defensively — a torn invariant writes one entry, not two).
//
// Removal is tombstoning (the ptr word flips to ALLOC_LOG_TOMBSTONE); the
// next rehash compacts them away. Probes stay bounded because the load law
// keeps at least a quarter of the slots empty, so every probe hits an empty
// slot in bounded steps.
//
// The host reads the state cells at ALLOC_LOG_STATE_ADDR (ir.ts) after
// `main` returns: base, capacity, live count, tombstones. `rho run
// --leak-report` walks the entries, buckets them by (type, site) and
// resolves each site offset against the source it compiled — the same
// offset-to-line law the trap record's location reports use.
// ---------------------------------------------------------------------------

/**
 * The alloc-log build's extra `rho_alloc` argument: the allocation site as an
 * `i32.const` (0 for the shared runtime helpers, which have no source site of
 * their own). A release build emits nothing, keeping its two-argument calls
 * byte-identical to the unchecked shape.
 */
function emitAllocSiteArg(w: ByteWriter, site: number): void {
  if (allocLogEmit) w.byte(OP_I32_CONST).s32(site);
}

/** The alloc-log build's `__rho_alloclog_put(ptr, tag, site)` tail call, or nothing in a release build. */
function emitAllocLogPutCall(w: ByteWriter, ptrL: number, tagL: number, siteL: number): void {
  if (!allocLogEmit) return;
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(tagL);
  w.byte(OP_LOCAL_GET).u32(siteL);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOCLOG_PUT));
}

/** The alloc-log build's `__rho_alloclog_remove(ptr)` call at a disposal step, or nothing in a release build. */
function emitAllocLogRemoveCall(w: ByteWriter, ptrL: number): void {
  if (!allocLogEmit) return;
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOCLOG_REMOVE));
}

/**
 * The probe hash: the multiplicative high bits of the block address,
 * `ptr * 0x9E3779B1 >> (clz(cap) + 1)`. A power-of-two capacity has
 * `clz(cap) + 1 = 32 - log2(cap)`, so the shift keeps exactly the top
 * log2(cap) bits and the value lands in [0, cap) with no second mask.
 * Pointers are 8-aligned, so the multiply's low bits would be useless — the
 * golden-ratio high bits spread them.
 */
function emitAllocLogHash(w: ByteWriter, ptrL: number, capL: number, dstL: number): void {
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_I32_CONST).s32(0x9E3779B1 | 0);
  w.byte(OP_I32_MUL);
  w.byte(OP_LOCAL_GET).u32(capL);
  w.byte(OP_I32_CLZ);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_SHR_U);
  w.byte(OP_LOCAL_SET).u32(dstL);
}

/**
 * Add `delta` to the u32 cell at `addr` (one of the alloc-log state words),
 * using `tmpL` as scratch. The computed sum lands in `tmpL` first and the
 * address is pushed below it after — `i32.store` pops value-then-address, so
 * the naive `addr; load; ...; addr; store` re-push hands the store the
 * computed sum as the ADDRESS and the constant as the value.
 */
function emitAllocLogCellAdd(w: ByteWriter, addr: number, delta: number, tmpL: number): void {
  w.byte(OP_I32_CONST).s32(addr);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(delta);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(tmpL);
  w.byte(OP_I32_CONST).s32(addr);
  w.byte(OP_LOCAL_GET).u32(tmpL);
  w.byte(OP_I32_STORE).u32(2).u32(0);
}

/**
 * Emit `__rho_alloclog_put(ptr: i32, tag: i32, site: i32)`: file one live
 * allocation in the side table. Doubles the entry array first when the new
 * load would pass 3/4 — the growth is a bump reservation whose region is zero
 * by the bump law, rehashed from the old array — then probes for the first
 * empty-or-tombstone slot from the hash and writes the entry there, reusing a
 * tombstone (its counter falls) before spending an empty slot (the live count
 * rises). The tag is masked to its low half before the store: enums pass
 * their variant packed into the high half and the host names types by the
 * plain tag. Included only in an alloc-log build.
 */
function emitRhoAllocLogPutBody(): Uint8Array {
  // params: 0 = ptr, 1 = tag, 2 = site
  // locals: 3 = cap, 4 = probe idx, 5 = entry addr, 6 = key at entry,
  //         7 = first tombstone addr (-1 = none), 8/9 = grow base/end,
  //         10 = grow scratch (old base / loop bound), 11 = grow scratch
  //         (old idx), 12 = grow scratch (newCap / byte count)
  const w = new ByteWriter();
  w.raw(encodeLocals([
    ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32,
  ]));

  // Lazy first reservation: cap == 0 means no table yet. Bump-reserve the
  // initial capacity; the region is zero (nothing above g_heap_ptr is ever
  // written), so the fresh bytes ARE the empty table.
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_INIT_CAP * ALLOC_LOG_ENTRY_SIZE).byte(OP_LOCAL_SET).u32(12);
  emitBumpPath(w, 8, 12, 9);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_LOCAL_GET).u32(8).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_CONST).s32(ALLOC_LOG_INIT_CAP).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_USED).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMB).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);

  // cap = *(ALLOC_LOG_CAP)
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);

  // Growth: (used + tombs + 1) * DEN > cap * NUM doubles the array — rehash
  // into a fresh bump region (zero), compacting the tombstones away.
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_USED).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMB).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_MAX_LOAD_DEN);
  w.byte(OP_I32_MUL);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_MAX_LOAD_NUM);
  w.byte(OP_I32_MUL);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // newCap = cap * 2 (local 10); newBytes = newCap * 12 (local 12);
  // newBase = bump(newBytes). Local 12 is spent on the byte count — the
  // capacity rides local 10 through the whole growth step.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(10);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(12);
  emitBumpPath(w, 8, 12, 9);
  // Rehash: for old = 0..cap, a live key (unsigned > 0 — skips empties and
  // tombstones alike) probes the new array for its first empty slot and
  // copies the three words across. The new array holds no tombstones.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(11);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_U).byte(OP_BR_IF).u32(1);
  // entry = oldBase + old * 12; key = *(entry)
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // probe: j = hash(key, newCap); while *(newBase + j*12) != 0: j = (j+1) & (newCap-1)
  emitAllocLogHash(w, 6, 10, 4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // copy the three words
  w.byte(OP_LOCAL_GET).u32(8).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END); // end if key live
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(11);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // install the new array; the tombstones are gone
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_LOCAL_GET).u32(8).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_LOCAL_GET).u32(10).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMB).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_LOCAL_SET).u32(3); // cap = newCap
  w.byte(OP_END);

  // Probe from the hash for the first empty slot (a live duplicate cannot
  // exist — every re-allocation's address had its entry removed at the
  // free-list push — but a match overwrites in place, defensively), naming
  // the first tombstone on the way as the preferred insert slot.
  emitAllocLogHash(w, 0, 3, 4);
  w.byte(OP_I32_CONST).s32(-1).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  // entry = *(ALLOC_LOG_BASE) + idx * 12; key = *(entry)
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(6);
  // key == ptr: overwrite the tag/site words and leave (defensive)
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(8);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  // key == 0: the insert slot is here (or the first tombstone seen) — leave
  // the loop with the empty slot's address in local 5
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(1);
  // key == -1: remember the first tombstone's address
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_I32_CONST).s32(-1).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(-1).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END); // end loop
  w.byte(OP_END); // end block — idx (4) names an empty slot

  // Insert: a remembered tombstone first (the slot turns live again: the
  // live count rises, the tombstone count falls), else the empty slot (the
  // live count rises).
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(-1).byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(8);
  emitAllocLogCellAdd(w, ALLOC_LOG_USED, 1, 13);
  emitAllocLogCellAdd(w, ALLOC_LOG_TOMB, -1, 13);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(8);
  emitAllocLogCellAdd(w, ALLOC_LOG_USED, 1, 13);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_alloclog_remove(ptr: i32)`: tombstone the live entry the dying
 * block's address names, moving one count from `used` to the tombstone side.
 * The probe walks until an empty slot: the load law keeps the table from
 * filling, so every probe terminates; a missing key (an allocation the log
 * never saw cannot die in it — but a doubly-removed one would) walks to the
 * same empty and leaves quietly. Included only in an alloc-log build.
 */
function emitRhoAllocLogRemoveBody(): Uint8Array {
  // param: 0 = ptr; locals: 1 = cap, 2 = probe idx, 3 = entry addr, 4 = key
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // No table (no logged allocation ever happened): nothing to remove.
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  emitAllocLogHash(w, 0, 1, 2);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(ALLOC_LOG_ENTRY_SIZE).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(4);
  // empty slot: the key is not present — done
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(1);
  // match: tombstone the slot and move one count from used to tombstones
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(ALLOC_LOG_TOMBSTONE).byte(OP_I32_STORE).u32(2).u32(0);
  emitAllocLogCellAdd(w, ALLOC_LOG_USED, -1, 4);
  emitAllocLogCellAdd(w, ALLOC_LOG_TOMB, 1, 4);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END); // end loop
  w.byte(OP_END); // end block
  w.byte(OP_END);
  return w.bytes;
}

// ---------------------------------------------------------------------------
// The cycle collector's helpers (a `EmitOptions.cycleCollector` build; the
// registry's alloc/link/dead machinery above runs in every gc build). The
// five-pass Bacon–Rajan adaptation lives in `rho_gc_collect`'s body; these
// are its limbs.
// ---------------------------------------------------------------------------

/**
 * Emit `__rho_gc_push(x: i32)`: push one node pointer onto the collector's
 * scratch stack. The cells (base / top / cap) are globals — the collector
 * runs between calls, so nothing else contends for them — and the entries
 * live in a bump-reserved region that grows by doubling, the drop-stack's
 * reservation law (a raw advance of the bump pointer, never `rho_alloc`,
 * whose free-list pop could hand the stack's own memory to an allocation).
 * A refused grow reports OOM like every bump path (the trap record in trap
 * mode, the `rho.oom` import in hook mode). The region is kept across
 * collects; `rho_abi_reset` zeroes the cells so the rewind cannot strand it.
 */
function emitGcPushBody(): Uint8Array {
  // param: 0 = x; locals: 1 = top, 2 = cap, 3 = newCap, 4 = newBase, 5 = newEnd, 6 = newBytes
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_GLOBAL_GET).u32(globalGcWorkTop).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkCap).byte(OP_LOCAL_SET).u32(2);

  // Fast path: top < cap — store at base + top*4, top += 1.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_GLOBAL_SET).u32(globalGcWorkTop);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Grow: newCap = cap == 0 ? 64 : cap * 2; newBytes = newCap * 4.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(GC_WORK_INIT_CAP).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(6);

  // newBase = g_heap_ptr; grow as needed; g_heap_ptr = newBase + newBytes.
  emitBumpPath(w, 4, 6, 5);

  // Move the live entries (a first reservation has none).
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4); // dst = newBase
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase); // src = old base
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL); // len = top * 4
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(4).byte(OP_GLOBAL_SET).u32(globalGcWorkBase);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_GLOBAL_SET).u32(globalGcWorkCap);

  // Store the entry at the new base and bump the top.
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_GLOBAL_SET).u32(globalGcWorkTop);

  w.byte(OP_END);
  return w.bytes;
}

/** Emit `__rho_gc_pop() -> i32`: pop one node pointer, 0 when the stack is empty. */
function emitGcPopBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  // top == 0: answer 0. Else top -= 1; answer *(base + top*4).
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkTop);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkTop);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_GLOBAL_SET).u32(globalGcWorkTop);
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkBase);
  w.byte(OP_GLOBAL_GET).u32(globalGcWorkTop);
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  w.byte(OP_END); // end function
  return w.bytes;
}

/**
 * Emit `__rho_gc_trailer(x: i32) -> i32`: the address of object `x`'s
 * registry link word. The shape directory reads the record's `sizeAligned`
 * (word 0) as the trailer law's BASE — with the one dynamic law spelled
 * inline: a string records 0 there and the base is align8(20 + masked
 * capacity) — then runs the allocator's class ladder over `base + 8`: the
 * block's capacity is `__rho_class_size(__rho_class_index(base + 8))`, exact
 * (`base + 8`) when the ladder runs out. The link word sits at `x + capacity
 * - 8`, the mark/state word at `x + capacity - 4` — the same two words the
 * allocator's zero range stops short of and every reuse reads back (see the
 * registry section's class-end law). The directory is total over the closed
 * world of a module's tags (see the registry section's table layout).
 */
function emitGcTrailerBody(): Uint8Array {
  // param: 0 = x; locals: 1 = tag, 2 = rec, 3 = base, 4 = capacity
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(1);
  // rec = gcShapesBase + DIR[tag] — the directory's words are the records'
  // table-relative byte offsets, so the record address adds the table base
  // (local 3 is free until the base lands there, so it holds the offset).
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(2);
  // base = *rec; the string's dynamic law: align8(STR_DATA + (cap & MASK)).
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK).byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(7).byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(-8).byte(OP_I32_AND);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(3);
  // capacity = idx < 32 ? __rho_class_size(__rho_class_index(base + 8))
  //                      : base + 8   (an oversized block carries no slack).
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
  w.byte(OP_I32_ADD);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
  w.byte(OP_LOCAL_TEE).u32(4); // the index doubles as the oversize check's operand
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
  w.byte(OP_I32_ADD);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(4);
  // answer x + capacity - 8: the link word's address (state at +4).
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_CONST).s32(-GC_REG_BYTES);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_ADD);
  w.byte(OP_END); // end function
  return w.bytes;
}

/**
 * Emit `__rho_gc_child(c: i32, mode: i32, color: i32) -> i32`: apply one
 * walk mode to one child pointer (callers pre-guard null and immortals —
 * anything below the heap base is not a counted object and carries no
 * trailer). Returns the number of subgraph edges the mode counted (only the
 * flood's rank count reads it). The modes:
 *   0 subtract — the Bacon–Rajan internal-reference pass: buffered -= 1
 *   1 mark     — root restoration: WHITE children turn `color` and push
 *   2 flood    — the garbage flood: WHITE children turn GRAY and push (1
 *                edge), GRAY children re-count (1 edge), BLACK lie outside
 *   3 dispose  — the collect's kill step: the child's count decays, and a
 *                GRAY child pushes for its own once-guarded disposal
 */
function emitGcChildBody(): Uint8Array {
  // params: 0 = c, 1 = mode, 2 = color; locals: 3 = trailer, 4 = state/low,
  //         5 = the flood's edge answer
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(3);

  // mode 0 (subtract): *(t + 4) -= 4 — buffered -= 1 (the color rides the
  // low two bits, so the count moves in steps of 4). The arm owns mode 0
  // exactly: the other three fall through to their own arms below.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(-4);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // st = *(t + 4); low = st & 3
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(3).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(4); // low

  // mode 1 (mark): if low == WHITE: state |= color (the low bits are 0, so
  // `or` writes the color); push. The guard owns WHITE exactly — a BLACK or
  // GRAY child is outside the flood and must not re-enter the stack.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // mode 2 (flood + count): WHITE -> GRAY + push + 1 edge; GRAY -> 1 edge;
  // BLACK (rooted, outside the garbage) -> 0. The answer lands in local 5.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4); // low
  w.byte(OP_I32_EQZ); // WHITE exactly: a GRAY child counts its back edge, a
  w.byte(OP_IF).byte(BLOCK_VOID); // BLACK child lies outside the garbage
  // WHITE: turn GRAY, push, count the edge
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_ELSE);
  // GRAY counts (a back edge or a re-entry), BLACK does not
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // mode 3 (dispose, the only mode left): rc -= 1; if low == GRAY: push.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit the hash-table slot walk shared by `__rho_gc_walk`'s modes: for every
 * LIVE slot (control >= 2 — empties and tombstones hold nothing), apply the
 * mode to the slot's key and/or value pointer. The slot stride is read off
 * the object (+28), the same law the drop walk's slot loop uses.
 */
function emitGcHashSlots(
  w: ByteWriter,
  objL: number,
  modeL: number,
  colorL: number,
  edgesL: number,
  dropKey: boolean,
  dropValue: boolean,
  scratch: { i: number; cap: number; data: number; slot: number },
): void {
  w.byte(OP_LOCAL_GET).u32(objL).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(scratch.cap);
  w.byte(OP_LOCAL_GET).u32(objL).byte(OP_I32_LOAD).u32(2).u32(HT_DATA).byte(OP_LOCAL_SET).u32(scratch.data);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(scratch.i);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(scratch.i).byte(OP_LOCAL_GET).u32(scratch.cap).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(scratch.data);
  w.byte(OP_LOCAL_GET).u32(scratch.i);
  w.byte(OP_LOCAL_GET).u32(objL).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_SIZE_FIELD).byte(OP_I32_MUL);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(scratch.slot);
  // if *(slot) > 1 (unsigned): live slot
  w.byte(OP_LOCAL_GET).u32(scratch.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // A child below the heap base (null, or a static immortal — a string
  // literal can sit in a key slot) is not a counted object: the guard runs
  // before the mode call, exactly like the walk's other arms. The load runs
  // twice — the guard consumes the first copy, the call takes the second
  // (slot loads are side-effect-free).
  const slotChildGuard = (slotField: number): void => {
    w.byte(OP_LOCAL_GET).u32(scratch.slot).byte(OP_I32_LOAD).u32(2).u32(slotField);
    w.byte(OP_I32_CONST).s32(heapBase);
    w.byte(OP_I32_GE_U);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(scratch.slot).byte(OP_I32_LOAD).u32(2).u32(slotField);
    w.byte(OP_LOCAL_GET).u32(modeL).byte(OP_LOCAL_GET).u32(colorL);
    w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
    w.byte(OP_LOCAL_GET).u32(edgesL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(edgesL);
    w.byte(OP_END);
  };
  if (dropKey) slotChildGuard(HT_SLOT_KEY);
  if (dropValue) slotChildGuard(HT_SLOT_VAL);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(scratch.i).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(scratch.i);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
}

/**
 * Emit `__rho_gc_walk(x: i32, mode: i32, color: i32) -> i32`: run one shape
 * walk over object `x`'s strong children in `mode` (see `__rho_gc_child`),
 * answering the edge count. The builtin collection tags walk their dynamic
 * regions inline — Array[heap] elements, and the LIVE slots of hash tables
 * with heap keys and/or values — and mode 3 recycles each raw buffer after
 * its children (the drop walk's own disposal order). Every other tag reads
 * its shape record: kind 0 walks `n` strong-field offsets, kind 1 selects
 * the tag word's high half as the variant and walks that variant's block.
 * Weak slots are not edges (they observe without keeping alive) and never
 * appear in a record's lists.
 */
function emitGcWalkBody(): Uint8Array {
  // params: 0 = x, 1 = mode, 2 = color
  // locals: 3 = tag, 4 = rec, 5 = i, 6 = len, 7 = data, 8 = slot addr,
  //         9 = child, 10 = variant/kind, 11 = block, 12 = edges
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(12);

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(3);

  // Array[heap] (2): every element is a strong edge; the element buffer
  // recycles in dispose mode (cap * 4 — heap slots are always words).
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(ARRAY_HEAP_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6); // len
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(7); // data
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
  // if child >= heapBase: edges += child(child, mode, color)
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_CONST).s32(heapBase).byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(12);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropBufferPush(w, 0, 4, 4, 5, 6);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Set[heap] (9): every live slot's key. Map[heap K/V] (5/6/7): the tag
  // decides which halves are strong edges.
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(SET_HEAP_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGcHashSlots(w, 0, 1, 2, 12, true, false, { i: 5, cap: 6, data: 7, slot: 8 });
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropBufferPush(w, 0, null, 4, 5, 6);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(MAP_KHEAP_TYPE_TAG).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // dropK = tag != MAP_VHEAP (6); dropV = tag != MAP_KHEAP (5)
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(MAP_VHEAP_TYPE_TAG);
  w.byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGcHashSlots(w, 0, 1, 2, 12, true, false, { i: 5, cap: 6, data: 7, slot: 8 });
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(MAP_KHEAP_TYPE_TAG);
  w.byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGcHashSlots(w, 0, 1, 2, 12, false, true, { i: 5, cap: 6, data: 7, slot: 8 });
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropBufferPush(w, 0, null, 4, 5, 6);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // The scalar builtins (0 string, 1 scalar array, 3 bytes, 4 scalar map,
  // 8 scalar set, 10 byte-packed array) carry no strong children.
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(ARRAY_BYTE_TYPE_TAG + 1); // 11 — tags below it are builtins
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // A user tag: the shape record drives the walk (rec = base + DIR[tag];
  // local 9 holds the table-relative offset while the base joins it).
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);

  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_LOAD).u32(2).u32(8); // kind at word 2
  w.byte(OP_I32_CONST).s32(GC_KIND_PLAIN);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // n at word 3; offsets from word 4.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  // off = *(rec + 16 + i*4) — the field's byte offset
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(16).byte(OP_I32_ADD); // word 4 -> byte 16
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  // child = *(x + off)
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_CONST).s32(heapBase).byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(12);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Kind 1 (enum): variant = the tag word's high half; the record's variant
  // table points at each variant's [n, offsets...] block.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_LOAD).u32(2).u32(8);
  w.byte(OP_I32_CONST).s32(GC_KIND_ENUM);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6); // v
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(16).byte(OP_I32_SHR_U).byte(OP_LOCAL_SET).u32(10); // variant
  // variant < v (a runtime value is type-correct; defensively skip else)
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // blockOff = *(rec + 16 + variant*4); block = rec + blockOff*4
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(16).byte(OP_I32_ADD); // word 4 -> byte 16
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0); // word offset of the variant block
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(11);
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(6); // n
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  // off = *(block + 4 + i*4); child = *(x + off)
  w.byte(OP_LOCAL_GET).u32(11);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(4).byte(OP_I32_ADD); // word 1 -> byte 4
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(9);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_I32_CONST).s32(heapBase).byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(9).byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_CHILD));
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(12);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Kind 2 (builtin) and any other record: no strong children from the
  // record — the builtins walked above.
  w.byte(OP_LOCAL_GET).u32(12);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_gc_dispose_one(x: i32)`: kill one gray object exactly once.
 * The record's hook word calls the struct's `impl Drop` first (the same
 * borrowed-view law the drop walk keeps — the hook reads live fields; a
 * hook must not resurrect garbage, the standard finalizer law), the dispose
 * mode walks the children (counts decay, gray children queue), then the
 * block's registry entry goes DEAD (still linked — the next collect's pass
 * one unlinks it and marks it UNLINKED), the block recycles at its exact
 * class size (`(trailer - x) + 8` — the trailer helper's class-end law),
 * the live counter drops, and an alloc-log build tombstones the leak-report
 * entry. Builtin tags carry no hook and take their size from the same
 * record the trailer reads.
 */
function emitGcDisposeOneBody(hookType: () => number): Uint8Array {
  // param: 0 = x; locals: 1 = trailer (then the push size), 2 = rec,
  //         3 = hook, 4 = tag, 5/6 = free-list push scratch
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // t = trailer(x)
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(1);
  // rec = gcShapesBase + DIR[x.tag & 0xffff]; hook = rec[1]. Local 5 holds
  // the table-relative offset while the base joins it.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(3);
  // if hook (a funcref-table slot): call_indirect hook(x)
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_CALL_INDIRECT).u32(hookType()).byte(0x00); // table 0
  w.byte(OP_END);

  // children: dispose mode (the walk answers an edge count; dispose discards)
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_WALK));
  w.byte(OP_DROP);

  // *(t + 4) = DEAD — the registry entry goes stale (lazily unlinked).
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
  w.byte(OP_I32_STORE).u32(2).u32(4);

  // recycle: push size = (t - x) + 8, the grown request.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(1); // size in local 1 (the trailer address is spent)
  emitFreeListPush(w, 0, 1, 5, 6);

  // g_live_objects -= 1
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);

  // alloc-log: the entry goes with the block (a build with the log on)
  emitAllocLogRemoveCall(w, 0);

  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_gc_collect() -> i32`: Bacon–Rajan trial deletion over the whole
 * registry. Five passes over the linked list (each step reads its next
 * pointer through the shape trailer):
 *
 *  1. Unlink + snapshot: stale (DEAD) entries leave the list (their state
 *     word goes UNLINKED, so a later free-list reuse of the block links
 *     fresh — the registry section's reuse law); every live entry's state
 *     becomes `(strong_rc << 2) | WHITE` — the buffered count the trial
 *     deletion works on.
 *  2. Subtract internal references: every strong edge from a registered
 *     object decrements its target's buffered count. For RC the internal
 *     count IS the strong count, so what remains is the EXTERNAL reference
 *     count — the algorithm's rootness, computed per object.
 *  3. Root restoration: everything externally referenced marks BLACK and
 *     floods BLACK through its strong children — the live set.
 *  4. Garbage flood + rank: each remaining WHITE island floods GRAY while
 *     counting nodes, internal edges and islands. The freed answer is the
 *     subgraph's circuit rank `edges - nodes + islands` — the number of
 *     independent cycles (a plain mutual pair is one, a ring one, a cycle
 *     holding a tree still one, two rings joined by a path two). Zombies
 *     (weak-retained, DEAD since their strong death) are not in the list.
 *  5. Disposal: every GRAY object dies once — color-guarded against the
 *     double pushes the disposal walk itself queues — through
 *     `__rho_gc_dispose_one`.
 *
 * Returns the cycle count. Deterministic for a deterministic program: the
 * registry order is a deterministic function of the run's allocation and
 * reuse history (a resumed block sits where it first linked — see the
 * registry section's reuse law) and the passes iterate it exactly.
 * Full-heap and O(live + dead-since-last-collect) (plus the edge walks) —
 * idle-time work between calls, never mid-call.
 */
function emitGcCollectBody(): Uint8Array {
  // locals: 0.. = freed, prev, prevT, cur, t, st, nxt, islands, nodes, edges, y
  const L_FREED = 0;
  const L_PREV = 1;
  const L_PREVT = 2;
  const L_CUR = 3;
  const L_T = 4;
  const L_ST = 5;
  const L_NXT = 6;
  const L_ISLANDS = 7;
  const L_NODES = 8;
  const L_EDGES = 9;
  const L_Y = 10;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_FREED);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_PREV);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_PREVT);

  // -- Pass 1: unlink DEAD entries, snapshot buffered counts.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_NXT);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // unlink: prev == 0 -> g_gc_head = next; else *prevT = next. The state
  // word goes UNLINKED so a later free-list reuse of the block links fresh
  // instead of resuming an entry that no longer exists (the reuse law).
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_I32_CONST).s32(GC_STATE_UNLINKED);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_PREV);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_PREVT);
  w.byte(OP_LOCAL_GET).u32(L_NXT);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(L_NXT).byte(OP_GLOBAL_SET).u32(globalGcHead);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  // state = strong_rc << 2 (WHITE bits are 0)
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_LOCAL_SET).u32(L_PREV);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_LOCAL_SET).u32(L_PREVT);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_NXT).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // -- Pass 2: subtract internal references.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_WALK));
  w.byte(OP_DROP); // the walk's edge count is meaningless in subtract mode
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // -- Pass 3: root restoration. Roots: buffered > 0 (state >= 4).
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(GC_COLOR_BLACK);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // drain: flood BLACK through the rooted set
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_POP)).byte(OP_LOCAL_SET).u32(L_Y);
  w.byte(OP_LOCAL_GET).u32(L_Y).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_Y);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_CONST).s32(GC_COLOR_BLACK);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_WALK));
  w.byte(OP_DROP); // mark mode answers no edges
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // -- Pass 4: garbage flood + rank.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_ISLANDS);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_NODES);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_EDGES);
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID); // WHITE
  w.byte(OP_LOCAL_GET).u32(L_ISLANDS).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_ISLANDS);
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  // drain the island: count nodes on pop, edges through the flood
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_POP)).byte(OP_LOCAL_SET).u32(L_Y);
  w.byte(OP_LOCAL_GET).u32(L_Y).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_NODES).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_NODES);
  w.byte(OP_LOCAL_GET).u32(L_EDGES);
  w.byte(OP_LOCAL_GET).u32(L_Y);
  w.byte(OP_I32_CONST).s32(2);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_WALK));
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(L_EDGES);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // freed = edges - nodes + islands
  w.byte(OP_LOCAL_GET).u32(L_EDGES);
  w.byte(OP_LOCAL_GET).u32(L_NODES);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_GET).u32(L_ISLANDS);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(L_FREED);

  // -- Pass 5: disposal. Queue the gray set, then kill once each.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_PUSH));
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_POP)).byte(OP_LOCAL_SET).u32(L_Y);
  w.byte(OP_LOCAL_GET).u32(L_Y).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  // once-guard: still GRAY (dispose_one flips it to DEAD)
  w.byte(OP_LOCAL_GET).u32(L_Y).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(3);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(GC_COLOR_GRAY);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_Y);
  w.byte(OP_CALL).u32(rt(FN_RHO_GC_DISPOSE_ONE));
  w.byte(OP_END);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(L_FREED);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_abi_reset() -> i32`: the whole-heap reset. One registry walk —
 * every non-DEAD entry runs its shape record's Drop hook exactly once
 * (registry order, a deterministic function of the run's allocation and
 * reuse history), and EVERY walked entry's state word goes UNLINKED: the
 * head zeroes below, so a post-reset reuse of any block must link fresh —
 * never resume an entry that no longer exists. Then the allocator resets
 * wholesale: the live counter and the registry head zero, the bump pointer
 * back to `heapStart`, both free-list head tables emptied (the reserved
 * object table, and the gc build's static raw table), and (when the build
 * carries them) the collector's scratch-stack cells and the alloc-log table
 * cells zeroed so the next use re-reserves. Returns the number of objects
 * dropped.
 *
 * THE VIEW LAW: a reset drops every object, including one a host holds a
 * view over — legal only while the host holds no view and no unreleased
 * result (the generated glue refuses by name; a raw host upholds the law
 * itself). A Drop hook that allocates during the walk sees its object go
 * with the wholesale reset; hooks must not resurrect, the finalizer law.
 */
function emitGcResetBody(hookType: () => number): Uint8Array {
  // locals: 0 = dropped, 1 = cur, 2 = t, 3 = st, 4 = nxt, 5 = rec,
  //         6 = hook (then the free-list head sweep's loop index)
  const L_DROPPED = 0;
  const L_CUR = 1;
  const L_T = 2;
  const L_ST = 3;
  const L_NXT = 4;
  const L_REC = 5;
  const L_HOOK = 6;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_DROPPED);

  // The walk: hook each live entry once, count; EVERY walked entry goes
  // UNLINKED — the head zeroes below, so a post-reset reuse must link fresh,
  // and a dead-but-still-linked entry (stale since its strong death) must
  // not read as a resume candidate. A DEAD entry's Drop hook already ran at
  // its death; it is neither hooked nor counted here.
  w.byte(OP_GLOBAL_GET).u32(globalGcHead).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_CALL).u32(rt(FN_RHO_GC_TRAILER)).byte(OP_LOCAL_SET).u32(L_T);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_LOCAL_GET).u32(L_T).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_NXT);
  w.byte(OP_LOCAL_GET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
  w.byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // rec = gcShapesBase + DIR[cur.tag & 0xffff]; hook = rec[1]. The record's
  // table-relative offset rides the spent st local while the base joins it
  // (nxt — the walk's next step — must survive the arm).
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(L_CUR).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(L_ST);
  w.byte(OP_I32_CONST).s32(gcShapesBase);
  w.byte(OP_LOCAL_GET).u32(L_ST).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_REC);
  w.byte(OP_LOCAL_GET).u32(L_REC).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_LOCAL_SET).u32(L_HOOK);
  w.byte(OP_LOCAL_GET).u32(L_HOOK);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_CUR);
  w.byte(OP_LOCAL_GET).u32(L_HOOK);
  w.byte(OP_CALL_INDIRECT).u32(hookType()).byte(0x00); // table 0
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L_DROPPED).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_DROPPED);
  w.byte(OP_END);
  // *(t + 4) = UNLINKED — every entry, live or stale (see the walk comment).
  w.byte(OP_LOCAL_GET).u32(L_T);
  w.byte(OP_I32_CONST).s32(GC_STATE_UNLINKED);
  w.byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(L_NXT).byte(OP_LOCAL_SET).u32(L_CUR);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);

  // The wholesale reset. `heapBase` is the effective heap start (emitWasm
  // assigns it before any body generates).
  w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(globalGcHead);
  w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(heapBase).byte(OP_GLOBAL_SET).u32(GLOBAL_HEAP_PTR);
  // 32 object free-list heads: *(FREE_HEADS + i*4) = 0
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_HOOK); // loop scratch
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(FREE_LIST_CLASSES).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_I32_CONST).s32(FREE_HEADS);
  w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_HOOK);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  if (gcEmit) {
    // 32 raw free-list heads (the gc build's static second table): zeroed
    // the same way, so both teams start the fresh module state empty.
    w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L_HOOK);
    w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(FREE_LIST_CLASSES).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
    w.byte(OP_I32_CONST).s32(gcRawHeads);
    w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_LOCAL_GET).u32(L_HOOK).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L_HOOK);
    w.byte(OP_BR).u32(0);
    w.byte(OP_END).byte(OP_END);
  }
  if (gcCollectEmit) {
    // the collector's scratch stack cells: the rewind strands the region,
    // so the next collect re-reserves.
    w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(globalGcWorkBase);
    w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(globalGcWorkTop);
    w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(globalGcWorkCap);
  }
  if (allocLogEmit) {
    // the leak-report table lived in the heap: its cells go with the rewind.
    w.byte(OP_I32_CONST).s32(ALLOC_LOG_BASE).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(ALLOC_LOG_CAP).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(ALLOC_LOG_USED).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(ALLOC_LOG_TOMB).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  }

  w.byte(OP_LOCAL_GET).u32(L_DROPPED);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_trace_push(namePtr: i32, nameLen: i32, site: i32)`: append one
 * shadow-stack entry — the CALLER function's pool-interned name bytes and
 * the call site's source offset — for the debug build's backtraces. The
 * state cells sit in the reserved runtime region (TRACE_STACK_BASE; see
 * ir.ts); the entries live in a bump-reserved heap region that grows by
 * doubling, the drop-stack's reservation law (a raw advance of the bump
 * pointer — never `rho_alloc`, whose free-list pop could hand a frame's
 * bookkeeping memory to an allocation). On exhaustion the region moves to a
 * fresh bump block twice the size and the live entries are copied; a refused
 * memory grow reports OOM through the imported `rho.oom`, like the
 * allocator's bump path. The region is kept after the entries pop (only the
 * count cell returns to 0 — main's and the exports' reset), so repeated deep
 * call chains reuse the same reservation.
 */
function emitRhoTracePushBody(): Uint8Array {
  // params: 0 = namePtr, 1 = nameLen, 2 = site
  // locals: 3 = count, 4 = cap, 5 = entryAddr, 6 = newBase, 7 = newEnd, 8 = newBytes
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_CAPACITY).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(4);

  // Fast path: count < cap — store the three words at base + count*12 and
  // bump the count. (count*12 = (count << 3) + (count << 2).)
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(3).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(4).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(8).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Grow: newCap = cap == 0 ? 64 : cap * 2; newBytes = newCap * 12
  // ((cap << 3) + (cap << 2) — the entry stride is 12 bytes).
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_SHL).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_INIT_CAP).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(3).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(8); // newCap * 12

  // newBase = g_heap_ptr; grow memory as needed; g_heap_ptr = newBase + newBytes.
  emitBumpPath(w, 6, 8, 7);

  // Move the live entries (a first reservation has none).
  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6); // dst = newBase
  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0); // src = old base
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(3).byte(OP_I32_SHL); // len = count * 12
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);

  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_CAPACITY).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(0);

  // Store the entry at the new base and bump the count (as in the fast path).
  w.byte(OP_I32_CONST).s32(TRACE_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(3).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL);
  w.byte(OP_I32_ADD).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(4).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(8).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_drop_child(ptr: i32)`: dispose one owned reference from inside
 * the disposal walk — the same null/immortal guard and strong-count
 * decrement `rho_drop` performs, but when the count hits 0 the block is
 * pushed onto the walk stack (with its weak-reachability flag) instead of
 * recursing into disposal. Every owned slot of a dying object — array
 * element, hash slot, struct/enum/closure field — drops through this helper,
 * which is what keeps the walk at constant Wasm-call depth: neither this
 * helper nor `__rho_drop_push` ever calls back into `rho_drop`. In a module
 * with drop hooks, the death also writes the pending marker (-1) into the
 * strong count, the same law `rho_drop`'s own death path applies, so a
 * pending block is never retired mid-walk while a hook's allocations run.
 */
function emitRhoDropChildBody(hasDropHooks: boolean): Uint8Array {
  // param: 0 = ptr; local: 1 = rc
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));

  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // rc = *(ptr + 0) - 1; *(ptr + 0) = rc
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // entry = ptr | (*(ptr + 4) != 0): the flag snapshots weak_rc at death,
  // before any disposal — the same point where rho_drop records it.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_NE);
  w.byte(OP_I32_OR);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP_PUSH));
  // The dying marker (hook modules only): strong reads -1 while pending.
  if (hasDropHooks) {
    w.byte(OP_LOCAL_GET).u32(0);
    w.byte(OP_I32_CONST).s32(-1);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }
  w.byte(OP_END);

  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_drop(ptr: i32)`: null-safe decrement of `strong_rc`. When the
 * count hits 0, the block is pushed onto the disposal walk's stack and the
 * walk runs: pop a dying block, dispatch on its `type_tag` to dispose every
 * heap-typed slot (array elements, hash slots and struct/enum/closure fields
 * go through `__rho_drop_child`; weak fields through `rho_weak_drop`), push
 * a collection's raw buffer back to its size-class free list, then recycle
 * the block itself — but only when it was NOT weakly reachable at death: the
 * push-time `weak_rc` snapshot rides the entry's bit 0, and a flagged block
 * stays addressable until some `rho_weak_drop` retires it.
 *
 * The snapshot law (why the flag is read at push, before any disposal): the
 * walk may drop a weak reference the object holds to ITSELF (a self- or
 * mutual weak cycle), and that nested `rho_weak_drop` retires the block the
 * moment its weak count hits 0 — potentially while the block still sits on
 * the stack or mid-disposal. The flag tells the walk whether a nested drop
 * can own the retirement, so a recycled block is never recycled a second
 * time and no pending block's memory is observed after its retirement (no
 * allocation runs inside the walk, so retired blocks keep their bytes until
 * the walk finishes).
 *
 * The walk is iterative: `__rho_drop_child` and `__rho_drop_push` never call
 * back into `rho_drop`, so freeing depth is bounded by linear memory (the
 * drop stack grows on demand), not by the Wasm call stack. Every block is
 * disposed exactly once and its block/buffers are recycled exactly once.
 *
 * Drop hooks (a struct with an `impl Drop`): the walk's struct branch calls
 * the user's `fn drop(mut self)` with the dying block as a borrowed view
 * BEFORE that branch's field disposal and free-list push — the hook reads
 * live fields and cannot be handed its own memory. The calls name kept user
 * functions (the only user targets a runtime body may carry; the validator
 * excepts exactly them), so a hook that itself drops objects re-enters
 * `rho_drop` — safe by the stack's own accounting: entries are pushed at
 * death and popped once, and the dying marker (strong == -1 while pending)
 * keeps a nested `rho_weak_drop` from retiring a block the walk still holds.
 * A module without hooks emits none of this, byte-identical to the plain
 * walk.
 */
function emitRhoDropBody(module: IrModule): Uint8Array {
  // param: 0 = ptr
  // locals: 1 = rc, 2 = typeTag, 3 = variantTag, 4 = i / push / class idx,
  //         5 = cap, 6 = dataPtr, 7 = slotAddr / slotSize, 8 = objSize,
  //         9 = mayRetire flag, 10 = cur (block being disposed),
  //         11 = walk top, 12 = walk entry
  const w = new ByteWriter();
  w.raw(encodeLocals([
    ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32, ValType.I32, ValType.I32, ValType.I32,
  ]));

  // The module's drop hooks (a struct with an `impl Drop`): their presence
  // switches two laws of the walk. (1) The dying marker — a pending block's
  // strong count reads -1, not 0, from the moment it is pushed until the
  // walk finishes disposing it — so a `rho_weak_drop` landing mid-walk (the
  // hook's own code, or another dying block's weak field) answers the
  // strong==0 test FALSE and cannot retire a block whose disposal is still
  // pending; the hook body may allocate, and without the marker that
  // allocation could reuse a retired-but-pending block the walk is still
  // reading and writing. A module without hooks keeps the plain 0 write and
  // compiles byte-identical to the pre-hook shape. (2) The hook call itself,
  // per struct branch below. `emitWasm` filled `dropHookIndices` (tag ->
  // kept hook's absolute index) before any body generated.
  const dropHooks = dropHookIndices;
  const hasDropHooks = dropHooks.size > 0;

  // Static immortals (and null) hold nothing to release.
  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // rc = *(ptr + 0) - 1; *(ptr + 0) = rc
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);

  // if rc == 0
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);

  // Death: push (ptr | weak_rc != 0) and run the walk. The flag snapshots
  // weak_rc here, before any disposal (see the snapshot law above).
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_NE);
  w.byte(OP_I32_OR);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP_PUSH));

  // The dying marker (hook modules only): strong_rc reads -1 while the block
  // is pending, so no mid-walk rho_weak_drop can retire it (see above). The
  // walk restores 0 (or recycles) at the block's own disposal step.
  if (hasDropHooks) {
    w.byte(OP_LOCAL_GET).u32(0);
    w.byte(OP_I32_CONST).s32(-1);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }

  // The disposal walk: until the stack drains, pop one entry, dispose it.
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  // break when the stack is empty
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(1);
  // top -= 1 (persisted); entry = stack[top]
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP);
  w.byte(OP_I32_CONST).s32(DROP_STACK_TOP).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(11);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(DROP_STACK_BASE).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(11).byte(OP_I32_CONST).s32(2).byte(OP_I32_SHL).byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_LOCAL_SET).u32(12);
  // cur = entry & -4 (pointers are 8-aligned; bit 0 carries the flag);
  // mayRetire = entry & 1
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_CONST).s32(-4).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(10);
  w.byte(OP_LOCAL_GET).u32(12).byte(OP_I32_CONST).s32(1).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(9);

  // alloc-log: the block is dying — its side-table entry goes with it (the
  // strong count hit zero, which is exactly the liveness the leak report
  // tracks; a weak-reachable block leaves the table here too, and only its
  // bytes wait for a later rho_weak_drop retirement).
  emitAllocLogRemoveCall(w, 10);

  // Load typeTag = *(cur + TYPE_TAG_OFFSET) & 0xffff — enums pack their
  // variant into the word's high half (ENUM_VARIANT_SHIFT, types.ts), and
  // every dispatch compare below matches the plain type tag.
  w.byte(OP_LOCAL_GET).u32(10);
  w.byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(2);

  // Recover the object block's byte size (its free-list class at recycle
  // time) before disposal mutates anything. Strings are 20 + cap, 8-aligned:
  // cap is fixed at allocation (in-place concat only grows len), so this is
  // the original request exactly. Arrays and bytes objects are 24 bytes, maps
  // and sets 32; struct/enum/closure tags get their layout size in their
  // disposal branch below. Unknown tags leave 0, which suppresses the recycle
  // push — the block is abandoned, never misclassified.
  emitBuiltinObjSize(w, 10, 2, 8);

  // Built-in collection element disposal:
  // Array[heap]: loop i = 0..len-1, drop *(dataPtr + i*4)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(ARRAY_HEAP_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(5); // len
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(6); // dataPtr
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP_CHILD));
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // Recycle the element buffer (cap * 4 bytes; heap slots are always words).
  emitDropBufferPush(w, 10, 4, 4, 1, 5);
  w.byte(OP_END);

  // Scalar arrays (1) carry no children, but their element buffer recycles
  // too. Wide-slot arrays (i64/f64 elements) carry no width tag, so the size
  // is understated at cap * 4 — safe: a block is only ever listed at or below
  // its true capacity (see the free-list law).
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(ARRAY_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropBufferPush(w, 10, 4, 4, 1, 5);
  w.byte(OP_END);

  // Byte-packed scalar arrays (10): the element buffer is cap BYTES — the
  // shared scalar-array push would state cap * 4, a class above the block's
  // true capacity, so they carry their own tag and recycle at cap * 1.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(ARRAY_BYTE_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropBufferPush(w, 10, 1, 4, 1, 5);
  w.byte(OP_END);

  // Bytes (3): no children; recycle the byte buffer (cap bytes, a power of
  // two). The initial 8-byte buffer is below the 16-byte minimum class and is
  // abandoned — a block may never be listed at a class above its capacity.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(5); // cap
  w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(6); // data
  // cap >= 16: push; the tiny initial buffer is abandoned.
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(16);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_ELSE);
  emitFreeListPush(w, 6, 5, 1, 4, true); // a raw Bytes buffer (a gc build: the raw table)
  w.byte(OP_END);
  w.byte(OP_END);

  // Set[heap]: the hash table stores its element in each live slot's key field;
  // walk every slot (cap, not len: tombstones and empties sit between entries).
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(SET_HEAP_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitDropHashTableSlots(w, 10, /* dropKey */ true, /* dropValue */ false);
  emitDropBufferPush(w, 10, null, 4, 1, 5);
  emitDropCtrlPush(w, 10, 1, 5);
  w.byte(OP_END);

  // Set (8) / Map (4) with scalar key and value: no children, buffers recycle.
  for (const tag of [MAP_TYPE_TAG, SET_TYPE_TAG]) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(tag);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitDropBufferPush(w, 10, null, 4, 1, 5);
    emitDropCtrlPush(w, 10, 1, 5);
    w.byte(OP_END);
  }

  // Map[K, V] with heap K and/or V
  for (const [tag, dropK, dropV] of [
    [MAP_KHEAP_TYPE_TAG, true, false],
    [MAP_VHEAP_TYPE_TAG, false, true],
    [MAP_KVHEAP_TYPE_TAG, true, true],
  ] as const) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(tag);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitDropHashTableSlots(w, 10, dropK, dropV);
    emitDropBufferPush(w, 10, null, 4, 1, 5);
    emitDropCtrlPush(w, 10, 1, 5);
    w.byte(OP_END);
  }

  // Structs with heap fields — including the one-field cells that mutably
  // captured variables live in (same layout shape, same drop law). Children
  // are disposed before the block itself is pushed to its free list at the
  // end of the walk iteration. A struct with an `impl Drop` runs its hook
  // FIRST — the user's `fn drop(mut self)` receives the dying block as a
  // borrowed view while every field still holds its value (the body can read
  // them, call their methods, print them), and the memory is still the
  // object's own: the block reaches its free list only at the end of this
  // iteration, after the fields are disposed, so nothing the hook allocated
  // can ever be handed the dying block. The call is ordinary Wasm call depth
  // (the hook returns before the walk continues), so a chain of dying Drop
  // structs stays as flat as the walk itself — depth is bounded by the drop
  // stack, never by recursion. A hook whose struct is only ever constructed
  // in dead code was not kept: its branch carries no call.
  for (const s of [...module.structs, ...(module.cells ?? [])]) {
    const heapFields = s.fields.filter((f) => f.heap);
    const hookIdx = dropHooks.get(s.typeId);
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(s.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(s.size).byte(OP_LOCAL_SET).u32(8);
    if (hookIdx !== undefined) {
      w.byte(OP_LOCAL_GET).u32(10);
      w.byte(OP_CALL).u32(hookIdx);
    }
    for (const f of heapFields) {
      w.byte(OP_LOCAL_GET).u32(10);
      w.byte(OP_I32_LOAD).u32(2).u32(f.offset);
      w.byte(OP_CALL).u32(rt(f.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP_CHILD));
    }
    w.byte(OP_END);
  }

  // Enums with payload slots: every enum branch records its layout size for
  // the recycle push (scalar-only enums like Option[i32] cells recycle too);
  // only variants with heap slots walk children.
  for (const e of module.enums) {
    const heapVariants = e.variants
      .map((v, idx) => ({ v, idx }))
      .filter((item) => item.v.slots.some((s) => s.heap));

    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(e.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(e.size).byte(OP_LOCAL_SET).u32(8);

    // variantTag = *(cur + TYPE_TAG_OFFSET) >> 16 — the packed variant
    // (allocEnum wrote it into the tag word's high half).
    w.byte(OP_LOCAL_GET).u32(10);
    w.byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_SHR_U);
    w.byte(OP_LOCAL_SET).u32(3);

    for (const { v, idx } of heapVariants) {
      w.byte(OP_LOCAL_GET).u32(3);
      w.byte(OP_I32_CONST).s32(idx);
      w.byte(OP_I32_EQ);
      w.byte(OP_IF).byte(BLOCK_VOID);
      for (const slot of v.slots) {
        if (!slot.heap) continue;
        w.byte(OP_LOCAL_GET).u32(10);
        w.byte(OP_I32_LOAD).u32(2).u32(slot.offset);
        w.byte(OP_CALL).u32(rt(slot.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP_CHILD));
      }
      w.byte(OP_END);
    }

    w.byte(OP_END);
  }

  // Closure objects with heap captures: their type tag is the capture
  // layout's id (see ClosureDef), and the capture slots are packed like
  // struct fields, so the same load-and-drop scheme applies.
  for (const c of module.closures ?? []) {
    const heapCaptures = c.captures.filter((f) => f.heap);
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(c.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(c.size).byte(OP_LOCAL_SET).u32(8);
    for (const f of heapCaptures) {
      w.byte(OP_LOCAL_GET).u32(10);
      w.byte(OP_I32_LOAD).u32(2).u32(f.offset);
      w.byte(OP_CALL).u32(rt(f.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP_CHILD));
    }
    w.byte(OP_END);
  }

  // Recycle the block only when it was NOT weakly reachable at death (flag
  // 0): decrement g_live_objects and push it to its size-class free list.
  // A flagged block keeps its memory addressable until some rho_weak_drop
  // retires it — and if that retirement already happened during this walk
  // (another dying block dropped the last weak reference), the nested
  // weak_drop pushed the block to the free list itself, so the flag makes
  // the walk skip a second recycle. objSize == 0 means an unknown tag —
  // abandon, never misclassify.
  //
  // A gc build marks the registry entry DEAD here — the block has left the
  // strong graph forever, whatever the weak flag says (a weak-retained
  // block's later retirement needs no registry write). The trailer rides the
  // CLASS END — the capacity the allocator reserved for this block, computed
  // through the same ladder `rho_alloc` used — so the write lands on the
  // same two words every life of the block used (see the registry section's
  // class-end law). The store is skipped for an unknown tag (size 0), whose
  // entry the collector then treats as stale by the same marker it cannot
  // write — impossible for a well-formed heap, defensively abandoned either
  // way. The free-list push size ends up the exact class size, which
  // classifies back into the block's own class.
  if (gcEmit) {
    // size = (objSize + 7) & -8: the aligned logical size...
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_I32_CONST).s32(7);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(-8);
    w.byte(OP_I32_AND);
    w.byte(OP_LOCAL_SET).u32(8);
    // if size != 0 (an unknown tag abandons): size += GC_REG_BYTES — the
    // allocation request the class ladder saw — then the class end.
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
    w.byte(OP_I32_ADD);
    w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
    w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
    w.byte(OP_LOCAL_SET).u32(8);
    w.byte(OP_LOCAL_GET).u32(10);
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_I32_CONST).s32(4);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(GC_STATE_DEAD);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    w.byte(OP_END);
  }
  // Hook modules restore the block's strong count to 0 first: the block was
  // parked at -1 while pending (the dying marker), and a later rho_weak_drop
  // retires it only against a true 0. With the marker law, a nested
  // weak_drop could not retire it mid-walk — so the flagged branch now also
  // answers "did the last weak die while the block sat pending?": weak == 0
  // means nobody is coming to retire it later, and the walk recycles here
  // (the same live-- and free-list push rho_weak_drop would have done).
  // A module without hooks keeps the exact plain shape.
  w.byte(OP_LOCAL_GET).u32(9);
  if (hasDropHooks) {
    w.byte(OP_IF).byte(BLOCK_VOID);
    // *(cur + 0) = 0 — the pending period is over; weak owns retirement now.
    w.byte(OP_LOCAL_GET).u32(10);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_STORE).u32(2).u32(0);
    // weak == 0: the last weak reference died while the block was pending —
    // retire it here.
    w.byte(OP_LOCAL_GET).u32(10).byte(OP_I32_LOAD).u32(2).u32(4);
    w.byte(OP_I32_EQZ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_SUB);
    w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);
    w.byte(OP_LOCAL_GET).u32(8);
    w.byte(OP_IF).byte(BLOCK_VOID);
    emitFreeListPush(w, 10, 8, 1, 4);
    w.byte(OP_END);
    w.byte(OP_END);
    w.byte(OP_ELSE);
  } else {
    w.byte(OP_I32_EQZ);
    w.byte(OP_IF).byte(BLOCK_VOID);
  }
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitFreeListPush(w, 10, 8, 1, 4);
  w.byte(OP_END);
  w.byte(OP_END);

  w.byte(OP_BR).u32(0); // next walk iteration
  w.byte(OP_END).byte(OP_END); // end loop, end block
  w.byte(OP_END); // end if rc == 0
  w.byte(OP_END); // end fn
  return w.bytes;
}

/**
 * Emit `rho_alloc_string(srcOffset: i32, len: i32) -> i32`:
 * Allocates a heap string object (header 8 + type_tag 4 + len 4 + capacity 4
 * + bytes) and copies `len` bytes from static linear memory starting at `srcOffset`.
 */
function emitRhoAllocStringBody(): Uint8Array {
  // params: 0 = srcOffset, 1 = len
  // locals: 2 = ptr, 3 = i (copy loop), 4 = ascii, 5 = i (scan loop)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // ptr = rho_alloc(STR_DATA + len, STRING_TYPE_TAG)
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(2);

  // *(ptr + STR_LEN) = len (the capacity word lands after the scan below)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);

  // Copy the bytes from the static pool into the heap string. Byte loop under
  // RT_BULK_COPY_MIN (interpolation text pieces are 1-2 bytes and there can be
  // dozens per fold), one bulk-memory copy above it.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN);
  w.byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2); // dst = ptr + STR_DATA
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0); // src = srcOffset
  w.byte(OP_LOCAL_GET).u32(1); // len
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(3);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);

  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA);

  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);

  // The ASCII flag: the source is whatever the caller points at (read_line's
  // input queue today), so the copied bytes are scanned once and the result
  // rides bit 31 of the capacity word (see the layout note on STR_CAP).
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_I32_CONST).s32(0x80);
  w.byte(OP_I32_LT_U);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  // *(ptr + STR_CAP) = len | (ascii ? STR_ASCII_FLAG : 0)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_IF).byte(ValType.I32);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);

  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Copy string content: for i in 0..len,
 * `*(dst + STR_DATA + dstOff + i) = *(src + STR_DATA + srcOff + i)`.
 * Every argument is a local holding a string pointer or a byte offset.
 * Four bytes at a time while they fit, then the rest one by one. Copy sizes
 * here are the pieces of a concatenation, tiny on average: the loop beats a
 * `memory.copy` builtin call on both V8 and Cranelift, so this one stays a
 * loop.
 */
function copyStringBytes(
  w: ByteWriter,
  dst: number,
  dstOff: number,
  src: number,
  srcOff: number,
  len: number,
  i: number,
): void {
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_LOCAL_SET).u32(i);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  // break when fewer than four bytes remain
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(len);
  w.byte(OP_I32_GT_U);
  w.byte(OP_BR_IF).u32(1);

  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dstOff);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(src);
  w.byte(OP_LOCAL_GET).u32(srcOff);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD).u32(0).u32(STR_DATA);
  w.byte(OP_I32_STORE).u32(0).u32(STR_DATA);

  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(i);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_LOCAL_GET).u32(len);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);

  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dstOff);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(src);
  w.byte(OP_LOCAL_GET).u32(srcOff);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA);

  w.byte(OP_LOCAL_GET).u32(i);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(i);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * Allocate a string whose length and capacity are both the `len` local's
 * value. `len` keeps its value; the pointer goes into the `ptr` local. The
 * `ascii` argument is the flag law for this construction site: `"always"`
 * when the content is ASCII by construction (digit strings), or an i32 local
 * holding 1/0 when it is computed — the flag rides bit 31 of the capacity
 * word (see the layout note on STR_CAP).
 */
function allocString(w: ByteWriter, len: number, ptr: number, ascii: { always: true } | { local: number }): void {
  // ptr = rho_alloc(STR_DATA + len, STRING_TYPE_TAG)
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(len);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(ptr);
  w.byte(OP_LOCAL_GET).u32(ptr);
  w.byte(OP_LOCAL_GET).u32(len);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  w.byte(OP_LOCAL_GET).u32(ptr);
  w.byte(OP_LOCAL_GET).u32(len);
  if ("always" in ascii) {
    w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
    w.byte(OP_I32_OR);
  } else {
    w.byte(OP_LOCAL_GET).u32(ascii.local);
    w.byte(OP_IF).byte(ValType.I32);
    w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
    w.byte(OP_ELSE);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_END);
    w.byte(OP_I32_OR);
  }
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);
}

/**
 * The grow-to-class law (the string `+=` realloc sites): inside the
 * only-owner grow branch (`2 * cap > total`, checked by the caller), pick the
 * fresh block's capacity.
 *
 * Above the fine band the classes are powers of two (256 B .. 32 MiB), and a
 * DOUBLED cap (`2 * cap`, the old law) straddles a class boundary most steps:
 * `rho_alloc(STR_DATA + cap)` then reserves the next power of two — up to a
 * block twice the size the string's bytes need, every growth step past
 * 224 B (probe 16's final block was 256 KiB for 64 KiB of bytes). So when the
 * request's class is one of the table's power-of-two classes, the capacity
 * rounds UP to fill that class exactly (`classSize(idx) - STR_DATA`): the
 * allocation request lands on the class boundary it would have been rounded
 * to anyway, the block is ~100% used at every growth step, and the drop
 * walk's `align8(20 + cap)` size recovery states the class size exactly.
 * Invariants, in order: the stored cap is always >= the length (a class size
 * is >= the aligned request, which is >= STR_DATA + total); the ASCII flag
 * rides bit 31 alone (the caller ORs it in at the store, as everywhere);
 * growth stays amortized (each realloc lands one class above the last, so a
 * growing accumulator copies O(total) bytes overall, the doubling chain's
 * own bound); and re-entry reuse keeps working (a request that names the
 * full class size recycles exactly-class LIFO blocks, tighter than ever).
 *
 * Below class 14 (the 224 B fine-band top) the doubling stands unchanged
 * — the fine classes make the straddle at most 7 bytes, and the fine-band
 * cap sequence is pinned behavior. At class 32+ (requests of 32 MiB and up)
 * the table is skipped and the oversized path reserves the request exactly,
 * so there is nothing to fill — doubling stands there too.
 *
 * `aL` is the accumulator (its masked cap word doubles on the fallback
 * paths), `totalL` the new byte length, `capL` the capacity local to set,
 * `idxL` a scratch local (the copy-loop counter — first written later by
 * `copyStringBytes`).
 */
function emitGrowToClassCap(w: ByteWriter, aL: number, totalL: number, capL: number, idxL: number): void {
  // idx = __rho_class_index(STR_DATA + total): the class the fresh block's
  // request is about to land in (the ladder is align-invariant — every class
  // size is a multiple of 8 — so the un-aligned sum names it exactly).
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(totalL);
  w.byte(OP_I32_ADD);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_INDEX));
  w.byte(OP_LOCAL_SET).u32(idxL);
  // 14 <= idx < FREE_LIST_CLASSES: the power-of-two band (256 B .. 32 MiB).
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(14);
  w.byte(OP_I32_GE_S);
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // cap = __rho_class_size(idx) - STR_DATA: the request fills the class.
  w.byte(OP_LOCAL_GET).u32(idxL);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_SET).u32(capL);
  w.byte(OP_ELSE);
  // Fine band or oversized: the doubling law as it stood.
  w.byte(OP_LOCAL_GET).u32(aL).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SHL);
  w.byte(OP_LOCAL_SET).u32(capL);
  w.byte(OP_END);
}

/**
 * Emit `rho_str_concat(a: i32, b: i32) -> i32`: consumes both strings and
 * returns one holding the bytes of `a` followed by those of `b`.
 *
 * When `a` is the only strong reference to its object and its capacity has
 * room, `b` is copied into `a`'s buffer instead of allocating. This is what
 * keeps `s += piece` in a loop from copying the whole string every time.
 */
function emitRhoStrConcatBody(): Uint8Array {
  // params: 0 = a, 1 = b
  // locals: 2 = lenA, 3 = lenB, 4 = total, 5 = capacity (then the offset 0), 6 = ptr, 7 = i, 8 = ascii flag
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(3);
  // ASCII flag of the result: both operands carry it (bit 31 of the capacity
  // word; masked out of every capacity read below).
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(8);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(8);

  // An empty operand disappears: the other string is the result.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_RETURN);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(4);

  // In place: *(a) == 1 && (*(a + STR_CAP) & STR_CAP_MASK) >= total
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_EQ);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  copyStringBytes(w, 0, 2, 1, 5, 3, 7);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  // The appended bytes changed the ASCII fact: rewrite the flag over `a`'s
  // unchanged capacity bits (local 8 holds both operands' flag bits ANDed).
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_I32_OR);
  w.byte(OP_LOCAL_SET).u32(8);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_RETURN);
  w.byte(OP_END);

  // capacity = total, or twice the capacity of `a` when this call is its only
  // owner, so that growing keeps doubling — except above the fine band, where
  // the growth rounds up to FILL the allocator class the request lands in
  // anyway (the grow-to-class law below): pow2 classes times a doubled cap
  // straddle into a block twice the needed size.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_EQ);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_GT_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGrowToClassCap(w, 0, 4, 5, 7);
  w.byte(OP_END);

  // A new string: the allocation takes the capacity, the length is the total.
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_LOCAL_GET).u32(8);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);

  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  copyStringBytes(w, 6, 5, 0, 5, 2, 7);
  copyStringBytes(w, 6, 2, 1, 5, 3, 7);

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_concat_n<pieces>(p0: i32, ..., pN-1: i32) -> i32`: consumes
 * every piece and returns one string holding them in order. One pass computes
 * the total size, one allocation, one copy per piece (static immortal pieces
 * are copied as plain bytes — their header makes rho_drop a no-op), then each
 * piece is released. This replaces the left fold of `rho_str_concat` calls
 * string interpolation used to lower to, which allocated once per fold step.
 */
/**
 * The shared emit context for the piece-formatting laws below: the writer,
 * three local accessors over whichever body's locals, and the local indices
 * each law reads and writes. `emitRhoStrConcatNBody` builds one over its own
 * locals; `emitRhoStrConcatScalarBody` builds one over its own — the emitted
 * byte sequences depend only on the local indices carried here.
 */
interface ConcatFormatCtx {
  w: ByteWriter;
  get(local: number): void;
  set(local: number): void;
  konst(value: number): void;
  /** The destination string pointer (a param index works too). */
  ptrL: number;
  /** The write cursor: the offset the next piece starts at. */
  offL: number;
  /** Scratch length local for the char laws. */
  lenL: number;
  /** The normalized code point local (char laws). */
  cpL: number;
  /** Scratch cursor local for the digit write loop. */
  scratchL: number;
  mag32L: number;
  q32L: number;
  mag64L: number;
  q64L: number;
}

// cp = normalized(src); the invalid-code-point law of rho_fmt_char.
function emitConcatNormalizeCp(c: ConcatFormatCtx, src: number, dstLocal: number): void {
  c.get(src);
  c.konst(0x10ffff);
  c.w.byte(OP_I32_GT_U);
  c.get(src);
  c.konst(0xd800);
  c.w.byte(OP_I32_SUB);
  c.konst(0x200);
  c.w.byte(OP_I32_LT_U);
  c.w.byte(OP_I32_OR);
  c.w.byte(OP_IF).byte(BLOCK_VOID);
  c.konst(0xfffd);
  c.set(dstLocal);
  c.w.byte(OP_ELSE);
  c.get(src);
  c.set(dstLocal);
  c.w.byte(OP_END);
}

// lenLocal = the UTF-8 byte length of the (already normalized) code point.
function emitConcatCharLenInto(c: ConcatFormatCtx, cpLocal: number): void {
  const { w } = c;
  const below = (limit: number): void => {
    c.get(cpLocal);
    c.konst(limit);
    w.byte(OP_I32_LT_U);
  };
  c.konst(1);
  c.set(c.lenL);
  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  c.konst(2);
  c.set(c.lenL);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  c.konst(3);
  c.set(c.lenL);
  w.byte(OP_ELSE);
  c.konst(4);
  c.set(c.lenL);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
}

// Write the UTF-8 encoding of c.cpL at ptr + STR_DATA + off; off += length.
function emitConcatCharWrite(c: ConcatFormatCtx, cpLocal: number): void {
  const { w } = c;
  // One byte per position: ((cp >> shift) & mask) | tag, stored at base + at.
  // Continuation bytes are masked with 0x3f — exactly the law of
  // `rho_fmt_char`, whose unmasked bytes once leaked bit 6 (and, in
  // three-byte sequences, bit 12) of the scalar into every continuation.
  const writeByte = (at: number, shift: number, mask: number, tag: number): void => {
    c.get(c.ptrL);
    c.get(c.offL);
    w.byte(OP_I32_ADD);
    c.konst(STR_DATA + at);
    w.byte(OP_I32_ADD);
    c.get(cpLocal);
    if (shift > 0) {
      c.konst(shift);
      w.byte(OP_I32_SHR_U);
    }
    c.konst(mask);
    w.byte(OP_I32_AND);
    c.konst(tag);
    w.byte(OP_I32_OR);
    w.byte(OP_I32_STORE8).u32(0).u32(0);
  };
  const below = (limit: number): void => {
    c.get(cpLocal);
    c.konst(limit);
    w.byte(OP_I32_LT_U);
  };
  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  writeByte(0, 0, 0xff, 0);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  writeByte(0, 6, 0xff, 0xc0);
  writeByte(1, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  writeByte(0, 12, 0xff, 0xe0);
  writeByte(1, 6, 0x3f, 0x80);
  writeByte(2, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  writeByte(0, 18, 0xff, 0xf0);
  writeByte(1, 12, 0x3f, 0x80);
  writeByte(2, 6, 0x3f, 0x80);
  writeByte(3, 0, 0x3f, 0x80);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  // off += 1, 2, 3 or 4 — the length law is the same one.
  emitConcatCharLenInto(c, cpLocal);
  c.get(c.offL);
  c.get(c.lenL);
  w.byte(OP_I32_ADD);
  c.set(c.offL);
}

// digits(+sign) of the word in `src` (signed like rho_fmt_i32/rho_fmt_i64,
// unsigned like rho_fmt_byte), into `lenLocal`; the kind's magnitude local is
// scratch.
function emitConcatDigitCount(
  c: ConcatFormatCtx,
  src: number,
  lenLocal: number,
  wide: boolean,
  signed: boolean,
): void {
  const { w } = c;
  const ltS = wide ? OP_I64_LT_S : OP_I32_LT_S;
  const divU = wide ? OP_I64_DIV_U : OP_I32_DIV_U;
  const eqz = wide ? OP_I64_EQZ : OP_I32_EQZ;
  const magL = wide ? c.mag64L : c.mag32L;
  const ten = (value: number): void => {
    if (wide) w.byte(OP_I64_CONST).s64(BigInt(value));
    else c.konst(value);
  };
  if (signed) {
    c.get(src);
    ten(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(wide ? ValType.I64 : ValType.I32);
    ten(0);
    c.get(src);
    w.byte(wide ? OP_I64_SUB : OP_I32_SUB);
    w.byte(OP_ELSE);
    c.get(src);
    w.byte(OP_END);
    c.set(magL);
  } else {
    c.get(src);
    c.set(magL);
  }
  c.konst(1);
  c.set(lenLocal);
  // The first division happens before the loop, exactly like the formatter:
  // len counts the remaining quotients, so 0..9 is one digit.
  c.get(magL);
  ten(10);
  w.byte(divU);
  c.set(magL);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  c.get(magL);
  w.byte(eqz);
  w.byte(OP_BR_IF).u32(1);
  c.get(lenLocal);
  c.konst(1);
  w.byte(OP_I32_ADD);
  c.set(lenLocal);
  c.get(magL);
  ten(10);
  w.byte(divU);
  c.set(magL);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  if (signed) {
    c.get(lenLocal);
    c.get(src);
    ten(0);
    w.byte(ltS);
    w.byte(OP_I32_ADD);
    c.set(lenLocal);
  }
}

// Write the digits of `src` at ptr + STR_DATA + off, fill from the end.
// `lenLocal` is recomputed here (every piece's measure/write phases share
// it), the magnitude is re-derived fresh for the write loop, and the kind's
// quotient local walks with the cursor. Advances off by the digit count.
function emitConcatDigitWrite(
  c: ConcatFormatCtx,
  src: number,
  lenLocal: number,
  wide: boolean,
  signed: boolean,
): void {
  const { w } = c;
  const ltS = wide ? OP_I64_LT_S : OP_I32_LT_S;
  const divU = wide ? OP_I64_DIV_U : OP_I32_DIV_U;
  const remU = wide ? OP_I64_REM_U : OP_I32_REM_U;
  const magL = wide ? c.mag64L : c.mag32L;
  const qL = wide ? c.q64L : c.q32L;
  const ten = (value: number): void => {
    if (wide) w.byte(OP_I64_CONST).s64(BigInt(value));
    else c.konst(value);
  };
  // mag = |src| (or src), q = mag; lenLocal = digits(+sign)
  if (signed) {
    c.get(src);
    ten(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(wide ? ValType.I64 : ValType.I32);
    ten(0);
    c.get(src);
    w.byte(wide ? OP_I64_SUB : OP_I32_SUB);
    w.byte(OP_ELSE);
    c.get(src);
    w.byte(OP_END);
    c.set(magL);
  } else {
    c.get(src);
    c.set(magL);
  }
  c.get(magL);
  c.set(qL);
  emitConcatDigitCount(c, src, lenLocal, wide, signed);
  // cursor = ptr + STR_DATA + off + len
  c.get(c.ptrL);
  c.konst(STR_DATA);
  w.byte(OP_I32_ADD);
  c.get(c.offL);
  w.byte(OP_I32_ADD);
  c.get(lenLocal);
  w.byte(OP_I32_ADD);
  c.set(c.scratchL);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  c.get(c.scratchL);
  c.konst(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_SET).u32(c.scratchL);
  c.get(c.scratchL);
  // '0' + q % 10
  c.konst(48);
  c.get(qL);
  ten(10);
  w.byte(remU);
  if (wide) w.byte(OP_I32_WRAP_I64);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  c.get(qL);
  ten(10);
  w.byte(divU);
  w.byte(OP_LOCAL_SET).u32(qL);
  // keep looping while the quotient is nonzero (i64 needs a zero test to
  // yield the i32 br_if condition; an i32 quotient is already one)
  c.get(qL);
  if (wide) {
    w.byte(OP_I64_EQZ);
    w.byte(OP_I32_EQZ);
  }
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  if (signed) {
    c.get(src);
    ten(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(BLOCK_VOID);
    c.get(c.ptrL);
    c.konst(STR_DATA);
    w.byte(OP_I32_ADD);
    c.get(c.offL);
    w.byte(OP_I32_ADD);
    c.konst(45); // '-'
    w.byte(OP_I32_STORE8).u32(0).u32(0);
    w.byte(OP_END);
  }
  c.get(c.offL);
  c.get(lenLocal);
  w.byte(OP_I32_ADD);
  c.set(c.offL);
}

function emitRhoStrConcatNBody(kinds: InterpPieceKind[]): Uint8Array {
  // params: 0..n-1 = pieces (a pointer for "str"/"char" — char still rides a
  // word — an i32 for "i32"/"byte", an i64 for "i64")
  // locals: n = len, n+1 = total, n+2 = ptr, n+3 = off, n+4 = zero,
  //         n+5 = scratch / write cursor, n+6 = normalized code point,
  //         n+7/n+8 = i32 magnitude/quotient, n+9/n+10 = i64 magnitude/quptient,
  //         n+11 = ASCII flag (bit 31 of the stored capacity word).
  // Each digit width formats through its own scratch pair, so a narrow piece
  // in an i64-carrying concat never mixes an i32 result into an i64 local.
  const n = kinds.length;
  const w = new ByteWriter();
  w.raw(encodeLocals([
    ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32,
    ValType.I64, ValType.I64, ValType.I32,
  ]));
  const lenL = n;
  const totalL = n + 1;
  const ptrL = n + 2;
  const offL = n + 3;
  const zeroL = n + 4;
  const scratchL = n + 5;
  const cpL = n + 6;
  const mag32L = n + 7;
  const q32L = n + 8;
  const mag64L = n + 9;
  const q64L = n + 10;
  const asciiL = n + 11;

  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  const strLen = (piece: number, lenLocal: number): void => {
    w.byte(OP_LOCAL_GET).u32(piece).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(lenLocal);
  };
  // The piece-formatting laws live at module level over a context: this body
  // and the scalar-append helpers (rho_str_concat_char and friends) share
  // them byte for byte.
  const fmt: ConcatFormatCtx = {
    w,
    get,
    set,
    konst,
    ptrL,
    offL,
    lenL,
    cpL,
    scratchL,
    mag32L,
    q32L,
    mag64L,
    q64L,
  };

  const digitKind = (kind: InterpPieceKind): { wide: boolean; signed: boolean } => {
    switch (kind) {
      case "i32":
        return { wide: false, signed: true };
      case "byte":
      case "u32":
        return { wide: false, signed: false };
      case "i64":
        return { wide: true, signed: true };
      case "u64":
        return { wide: true, signed: false };
      default:
        throw new Error("internal: non-digit concat piece kind");
    }
  };

  // Pass 1: total byte length, plus the ASCII flag — string pieces AND their
  // capacity word's flag bit in, one-char pieces carry it when the code point
  // is below 0x80, digit pieces are ASCII by construction (decimal digits
  // and the sign). The accumulator holds the flag in BIT 31 the whole way
  // (STR_ASCII_FLAG), never a bare 0/1: the store below ORs it straight into
  // the capacity word, and a low bit there would read as one extra capacity
  // byte — the drop walk's size recovery would then state a class above the
  // block's true class, and the free list would recycle the block oversized.
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG).byte(OP_LOCAL_SET).u32(asciiL);
  for (let k = 0; k < n; k++) {
    switch (kinds[k]) {
      case "str":
        w.byte(OP_LOCAL_GET).u32(totalL);
        w.byte(OP_LOCAL_GET).u32(k).byte(OP_I32_LOAD).u32(2).u32(STR_LEN);
        w.byte(OP_I32_ADD);
        w.byte(OP_LOCAL_SET).u32(totalL);
        w.byte(OP_LOCAL_GET).u32(k).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
        w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
        w.byte(OP_I32_AND);
        w.byte(OP_LOCAL_GET).u32(asciiL);
        w.byte(OP_I32_AND);
        w.byte(OP_LOCAL_SET).u32(asciiL);
        break;
      case "char":
        w.byte(OP_LOCAL_GET).u32(totalL);
        emitConcatNormalizeCp(fmt, k, cpL);
        emitConcatCharLenInto(fmt, cpL);
        w.byte(OP_LOCAL_GET).u32(lenL);
        w.byte(OP_I32_ADD);
        w.byte(OP_LOCAL_SET).u32(totalL);
        w.byte(OP_LOCAL_GET).u32(cpL);
        w.byte(OP_I32_CONST).s32(0x80);
        w.byte(OP_I32_LT_U);
        w.byte(OP_I32_CONST).s32(31);
        w.byte(OP_I32_SHL);
        w.byte(OP_LOCAL_GET).u32(asciiL);
        w.byte(OP_I32_AND);
        w.byte(OP_LOCAL_SET).u32(asciiL);
        break;
      case "i32":
      case "byte":
      case "u32":
      case "u64":
      case "i64": {
        const { wide, signed } = digitKind(kinds[k]!);
        w.byte(OP_LOCAL_GET).u32(totalL);
        emitConcatDigitCount(fmt, k, lenL, wide, signed);
        w.byte(OP_LOCAL_GET).u32(lenL);
        w.byte(OP_I32_ADD);
        w.byte(OP_LOCAL_SET).u32(totalL);
        break;
      }
    }
  }

  // ptr = rho_alloc(STR_DATA + total, STRING_TYPE_TAG)
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(totalL);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  w.byte(OP_LOCAL_SET).u32(ptrL);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(totalL).byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(totalL).byte(OP_LOCAL_GET).u32(asciiL).byte(OP_I32_OR).byte(OP_I32_STORE).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(offL);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(zeroL);

  // Pass 2: write every piece into the buffer.
  for (let k = 0; k < n; k++) {
    switch (kinds[k]) {
      case "str":
        strLen(k, lenL);
        copyStringBytes(w, ptrL, offL, k, zeroL, lenL, scratchL);
        w.byte(OP_LOCAL_GET).u32(offL);
        w.byte(OP_LOCAL_GET).u32(lenL);
        w.byte(OP_I32_ADD);
        w.byte(OP_LOCAL_SET).u32(offL);
        break;
      case "char":
        emitConcatNormalizeCp(fmt, k, cpL);
        emitConcatCharWrite(fmt, cpL);
        break;
      case "i32":
      case "byte":
      case "u32":
      case "u64":
      case "i64": {
        const { wide, signed } = digitKind(kinds[k]!);
        emitConcatDigitWrite(fmt, k, lenL, wide, signed);
        break;
      }
    }
  }

  // String pieces were consumed by the concat; scalar pieces are plain values.
  for (let k = 0; k < n; k++) {
    if (kinds[k] === "str") {
      w.byte(OP_LOCAL_GET).u32(k).byte(OP_CALL).u32(rt(FN_RHO_DROP));
    }
  }

  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_concat_char(a: i32, cp: i32) -> i32` and the digit twins
 * `rho_str_concat_i32` / `rho_str_concat_byte` / `rho_str_concat_i64`: consume
 * the string `a` and return `a`'s bytes followed by the formatted scalar — the
 * exact result of `rho_str_concat(a, rho_fmt_<scalar>(v))` with no intermediate
 * one-value string. This is the append lever behind every `s += "${expr}"`
 * site whose interpolation carries a single scalar piece: the old lowering paid
 * one allocation and one drop per appended character or digit before the
 * concat could even look at `a`'s buffer.
 *
 * The buffer laws are `emitRhoStrConcatBody`'s own: when `a` is the only strong
 * reference to its object and the capacity has room, the piece is written into
 * `a`'s buffer in place (the length and the ASCII flag rewritten over the
 * unchanged capacity bits); otherwise one fresh block holds the copy, with the
 * doubling rule (`2 * cap` when this call is the only owner and it exceeds the
 * total) keeping a growing accumulator amortized. The formatting laws are the
 * concat pieces' own — the same normalize/digit/char machinery over a context
 * whose locals are this body's.
 */
function emitRhoStrConcatScalarBody(kind: "char" | "i32" | "byte" | "u32" | "u64" | "i64"): Uint8Array {
  // params: 0 = a, 1 = v (an i32, or an i64 for the "i64"/"u64" kinds)
  // i32 locals: 2 = lenA, 3 = pieceLen, 4 = total, 5 = cap (then the fresh
  //   block's capacity), 6 = ptr, 7 = i (copy loop), 8 = ASCII flag,
  //   9 = normalized code point (char), 10 = char length (char),
  //   11 = write cursor, 12 = zero (copy offsets), 13 = scratch cursor,
  //   14 = mag32, 15 = q32
  // i64 locals: 16 = mag64, 17 = q64
  const wide = kind === "i64" || kind === "u64";
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(14).fill(ValType.I32).concat([ValType.I64, ValType.I64])));
  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  const fmt: ConcatFormatCtx = {
    w,
    get,
    set,
    konst,
    ptrL: 6, // rewritten per path: param 0 in place, the fresh block otherwise
    offL: 11,
    lenL: 10,
    cpL: 9,
    scratchL: 13,
    mag32L: 14,
    q32L: 15,
    mag64L: 16,
    q64L: 17,
  };
  // The piece written at fmt.ptrL + STR_DATA + cursor (local 11).
  const writePiece = (): void => {
    if (kind === "char") emitConcatCharWrite(fmt, 9);
    else emitConcatDigitWrite(fmt, 1, 10, wide, kind !== "byte" && kind !== "u32" && kind !== "u64");
  };

  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(STR_LEN);
  set(2); // lenA
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  set(5); // cap word
  get(5);
  konst(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  set(8); // ASCII flag of the accumulator
  get(5);
  konst(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  set(5); // capacity without the flag bit

  // pieceLen: the char length (after normalization) or the digit count. The
  // digits (and the minus sign) are ASCII by construction; a char is ASCII
  // exactly when its normalized code point is below 0x80.
  if (kind === "char") {
    emitConcatNormalizeCp(fmt, 1, 9);
    emitConcatCharLenInto(fmt, 9);
    get(10);
    set(3);
    get(9);
    konst(0x80);
    w.byte(OP_I32_LT_U);
    konst(31);
    w.byte(OP_I32_SHL);
    get(8);
    w.byte(OP_I32_AND);
    set(8);
  } else {
    emitConcatDigitCount(fmt, 1, 3, wide, kind !== "byte" && kind !== "u32" && kind !== "u64");
  }

  // total = lenA + pieceLen
  get(2);
  get(3);
  w.byte(OP_I32_ADD);
  set(4);

  // In place: *(a) == 1 && cap >= total — write the piece at a's own buffer.
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  konst(1);
  w.byte(OP_I32_EQ);
  get(5);
  get(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(2);
  set(11); // cursor = lenA
  fmt.ptrL = 0;
  writePiece();
  get(0);
  get(4);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  // The appended bytes decide the ASCII fact: rewrite the flag over a's
  // unchanged capacity bits (local 8 already carries accumulator AND piece).
  get(5);
  get(8);
  w.byte(OP_I32_OR);
  set(8); // cap | resultFlag — stored next (address then value)
  get(0);
  get(8);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);
  get(0);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // capacity = total, or twice the capacity of `a` when this call is its only
  // owner, so that growing keeps doubling — the rho_str_concat law, with the
  // same grow-to-class rounding above the fine band (see emitGrowToClassCap).
  get(4);
  set(5);
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  konst(1);
  w.byte(OP_I32_EQ);
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  konst(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  konst(1);
  w.byte(OP_I32_SHL);
  get(4);
  w.byte(OP_I32_GT_S);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitGrowToClassCap(w, 0, 4, 5, 7);
  w.byte(OP_END);

  // A fresh string: the allocation takes the capacity, the length is the total.
  konst(STR_DATA);
  get(5);
  w.byte(OP_I32_ADD);
  konst(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
  set(6);
  get(6);
  get(4);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  get(6);
  get(5);
  get(8);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(STR_CAP);

  // Copy a's bytes, then write the piece at ptr + lenA.
  konst(0);
  set(12);
  copyStringBytes(w, 6, 12, 0, 12, 2, 7);
  get(2);
  set(11); // cursor = lenA
  fmt.ptrL = 6;
  writePiece();

  get(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  get(6);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit the body of a function turning an integer into its decimal text:
 * `rho_fmt_i32(v: i32)`, `rho_fmt_byte(v: i32)` and `rho_fmt_i64(v: i64) -> i32`.
 * `byte` is written as an unsigned 32-bit number.
 */
function emitFmtIntBody(wide: boolean, signed: boolean): Uint8Array {
  // params: 0 = v
  // locals: 1 = magnitude (v's width), 2 = length, 3 = quotient (v's width), 4 = ptr, 5 = i
  const w = new ByteWriter();
  const word = wide ? ValType.I64 : ValType.I32;
  w.raw(encodeLocals([word, ValType.I32, word, ValType.I32, ValType.I32]));
  const ltS = wide ? OP_I64_LT_S : OP_I32_LT_S;
  const sub = wide ? OP_I64_SUB : OP_I32_SUB;
  const divU = wide ? OP_I64_DIV_U : OP_I32_DIV_U;
  const remU = wide ? OP_I64_REM_U : OP_I32_REM_U;
  const isZero = (): void => {
    w.byte(wide ? OP_I64_EQZ : OP_I32_EQZ);
  };

  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  const wordConst = (value: number): void => {
    if (wide) w.byte(OP_I64_CONST).s64(BigInt(value));
    else konst(value);
  };

  // magnitude = signed && v < 0 ? -v : v. The negation wraps, so the most
  // negative value comes out as its unsigned magnitude.
  if (signed) {
    get(0);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(word);
    wordConst(0);
    get(0);
    w.byte(sub);
    w.byte(OP_ELSE);
    get(0);
    w.byte(OP_END);
    set(1);
  } else {
    get(0);
    set(1);
  }

  // length = number of digits of the magnitude (at least 1), plus the sign
  konst(1);
  set(2);
  get(1);
  wordConst(10);
  w.byte(divU);
  set(3);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  get(3);
  isZero();
  w.byte(OP_BR_IF).u32(1);
  get(2);
  konst(1);
  w.byte(OP_I32_ADD);
  set(2);
  get(3);
  wordConst(10);
  w.byte(divU);
  set(3);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  if (signed) {
    get(2);
    get(0);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_I32_ADD);
    set(2);
  }

  // Decimal digits (and the minus sign) are ASCII by construction.
  allocString(w, 2, 4, { always: true });

  // Fill from the end, one digit per step, while the magnitude is not zero.
  get(2);
  set(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  get(5);
  konst(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(5);
  get(4);
  w.byte(OP_I32_ADD);
  konst(48);
  get(1);
  wordConst(10);
  w.byte(remU);
  if (wide) w.byte(OP_I32_WRAP_I64);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA);
  get(1);
  wordConst(10);
  w.byte(divU);
  set(1);
  get(1);
  isZero();
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);

  if (signed) {
    get(0);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(BLOCK_VOID);
    get(4);
    konst(45);
    w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA);
    w.byte(OP_END);
  }

  get(4);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_fmt_char(cp: i32) -> i32`: a one-character string holding the
 * UTF-8 encoding of the code point. An invalid code point becomes U+FFFD.
 */
function emitRhoFmtCharBody(): Uint8Array {
  // params: 0 = cp; locals: 1 = length (then the pointer), 2 = pointer, 3 = ascii
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  // Leave "cp is below `limit`" on the stack.
  const below = (limit: number): void => {
    get(0);
    konst(limit);
    w.byte(OP_I32_LT_U);
  };
  // *(ptr + STR_DATA + at) = ((cp >> shift) & mask) | tag
  const byte = (at: number, shift: number, mask: number, tag: number): void => {
    get(2);
    get(0);
    if (shift > 0) {
      konst(shift);
      w.byte(OP_I32_SHR_U);
    }
    konst(mask);
    w.byte(OP_I32_AND);
    konst(tag);
    w.byte(OP_I32_OR);
    w.byte(OP_I32_STORE8).u32(0).u32(STR_DATA + at);
  };

  // An invalid code point (past the last one, or a surrogate) becomes U+FFFD.
  get(0);
  konst(0x10ffff);
  w.byte(OP_I32_GT_U);
  get(0);
  konst(0xd800);
  w.byte(OP_I32_SUB);
  konst(0x200);
  w.byte(OP_I32_LT_U);
  w.byte(OP_I32_OR);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(0xfffd);
  set(0);
  w.byte(OP_END);

  // length = 1, 2, 3 or 4 bytes
  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(1);
  set(1);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(2);
  set(1);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(3);
  set(1);
  w.byte(OP_ELSE);
  konst(4);
  set(1);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  // The one-byte length IS the ASCII fact here: cp < 0x80 encodes as one
  // byte, anything else (including the U+FFFD normalization) does not.
  get(1);
  konst(1);
  w.byte(OP_I32_EQ);
  set(3);
  allocString(w, 1, 2, { local: 3 });

  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 0, 0xff, 0);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 6, 0xff, 0xc0);
  byte(1, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 12, 0xff, 0xe0);
  byte(1, 6, 0x3f, 0x80);
  byte(2, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  byte(0, 18, 0xff, 0xf0);
  byte(1, 12, 0x3f, 0x80);
  byte(2, 6, 0x3f, 0x80);
  byte(3, 0, 0x3f, 0x80);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);

  get(2);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit one UTF-8 decode step over the string whose pointer, cursor and length
 * live in `L.s` / `L.i` / `L.len` (all i32 locals). The step writes the decoded
 * scalar into `L.cp` and the byte count it consumed into `L.step`; `L.b` and
 * `L.ok` are scratch i32 locals owned by the caller.
 *
 * Decode law: a well-formed sequence yields its scalar. Every byte that cannot
 * take part in one — a stray continuation byte, an overlong/surrogate/out-of
 * -range lead, a sequence that would run past the end of the string — yields
 * one U+FFFD and consumes exactly one byte (the lead). This mirrors the encode
 * law of `rho_fmt_char`, which maps an invalid code point to U+FFFD.
 */
function emitUtf8DecodeStep(
  w: ByteWriter,
  L: {
    s: number;
    i: number;
    len: number;
    cp: number;
    step: number;
    b: number;
    ok: number;
  },
): void {
  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  // Push s[i + off]: fold pointer, cursor and the static STR_DATA payload
  // offset into the one address the load consumes.
  const byteAt = (off: number): void => {
    get(L.s);
    get(L.i);
    if (off > 0) {
      konst(off);
      w.byte(OP_I32_ADD);
    }
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  };
  // Push `i + off < len`: the byte at `off` is inside the string.
  const have = (off: number): void => {
    get(L.i);
    konst(off);
    w.byte(OP_I32_ADD);
    get(L.len);
    w.byte(OP_I32_LT_S);
  };
  // Push "s[i + off] is a continuation byte" (top two bits 10).
  const contAt = (off: number): void => {
    byteAt(off);
    konst(0xc0);
    w.byte(OP_I32_AND);
    konst(0x80);
    w.byte(OP_I32_EQ);
  };
  // ok &= <condition pushed by cond>
  const andOk = (cond: () => void): void => {
    cond();
    get(L.ok);
    w.byte(OP_I32_AND);
    set(L.ok);
  };

  // Defaults: one replacement scalar advancing one byte.
  konst(1);
  set(L.step);
  konst(0xfffd);
  set(L.cp);
  byteAt(0);
  set(L.b);

  // Push one scalar contribution: the lead byte's payload (off < 0) or a
  // continuation byte's low bits, masked and shifted into place.
  const cpPart = (shift: number, mask: number, off: number): void => {
    if (off < 0) {
      get(L.b);
    } else {
      byteAt(off);
    }
    konst(mask);
    w.byte(OP_I32_AND);
    if (shift > 0) {
      konst(shift);
      w.byte(OP_I32_SHL);
    }
  };

  get(L.b);
  konst(0x80);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // ASCII: the byte is its own scalar.
  get(L.b);
  set(L.cp);
  w.byte(OP_ELSE);
  get(L.b);
  konst(0xc2);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // 0x80..0xC1: a stray continuation byte or an overlong lead. Defaults stand.
  w.byte(OP_ELSE);
  get(L.b);
  konst(0xe0);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Two-byte lead C2..DF.
  konst(1);
  set(L.ok);
  andOk(() => have(1));
  andOk(() => contAt(1));
  get(L.ok);
  w.byte(OP_IF).byte(BLOCK_VOID);
  cpPart(6, 0x1f, -1);
  cpPart(0, 0x3f, 1);
  w.byte(OP_I32_OR);
  set(L.cp);
  konst(2);
  set(L.step);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  get(L.b);
  konst(0xf0);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Three-byte lead E0..EF. E0 excludes overlong (second byte >= 0xA0) and ED
  // excludes surrogates (second byte <= 0x9F). The surrogate law applies to
  // the ED lead ONLY: `b != 0xED`, spelled as `(b < 0xED) | (b > 0xED)`,
  // because ED sits mid-range — a plain `b < 0xED` would wrongly bind the
  // second byte of EE/EF leads too (U+FEFF and all of U+F000..U+FFFF decode
  // as three U+FFFD).
  konst(1);
  set(L.ok);
  andOk(() => have(2));
  andOk(() => contAt(1));
  andOk(() => {
    get(L.b);
    konst(0xe0);
    w.byte(OP_I32_GT_U);
    byteAt(1);
    konst(0x9f);
    w.byte(OP_I32_GT_U);
    w.byte(OP_I32_OR);
  });
  andOk(() => {
    get(L.b);
    konst(0xed);
    w.byte(OP_I32_LT_U);
    get(L.b);
    konst(0xed);
    w.byte(OP_I32_GT_U);
    w.byte(OP_I32_OR);
    byteAt(1);
    konst(0xa0);
    w.byte(OP_I32_LT_U);
    w.byte(OP_I32_OR);
  });
  andOk(() => contAt(2));
  get(L.ok);
  w.byte(OP_IF).byte(BLOCK_VOID);
  cpPart(12, 0x0f, -1);
  cpPart(6, 0x3f, 1);
  cpPart(0, 0x3f, 2);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_OR);
  set(L.cp);
  konst(3);
  set(L.step);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  get(L.b);
  konst(0xf5);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Four-byte lead F0..F4 (F5..FF would encode past U+10FFFF). F0 excludes
  // overlong (second byte >= 0x90) and F4 stops at U+10FFFF (second <= 0x8F).
  konst(1);
  set(L.ok);
  andOk(() => have(3));
  andOk(() => contAt(1));
  andOk(() => {
    get(L.b);
    konst(0xf0);
    w.byte(OP_I32_GT_U);
    byteAt(1);
    konst(0x8f);
    w.byte(OP_I32_GT_U);
    w.byte(OP_I32_OR);
  });
  andOk(() => {
    get(L.b);
    konst(0xf4);
    w.byte(OP_I32_LT_U);
    byteAt(1);
    konst(0x90);
    w.byte(OP_I32_LT_U);
    w.byte(OP_I32_OR);
  });
  andOk(() => contAt(2));
  andOk(() => contAt(3));
  get(L.ok);
  w.byte(OP_IF).byte(BLOCK_VOID);
  cpPart(18, 0x07, -1);
  cpPart(12, 0x3f, 1);
  cpPart(6, 0x3f, 2);
  cpPart(0, 0x3f, 3);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_OR);
  set(L.cp);
  konst(4);
  set(L.step);
  w.byte(OP_END); // the four-byte "ok" if
  w.byte(OP_END); // the b < 0xF5 if
  w.byte(OP_END); // the b < 0xF0 if
  w.byte(OP_END); // the b < 0xE0 if
  w.byte(OP_END); // the b < 0xC2 if
  w.byte(OP_END); // the b < 0x80 if
}

/** Emit `rho_str_chars(s: i32, arrTag: i32) -> i32`: decodes the string's
 * UTF-8 bytes into a fresh word-slot Array[char] and consumes `s`. Each byte
 * that cannot join a well-formed sequence yields one U+FFFD (see the decode
 * law on `emitUtf8DecodeStep`). An ASCII-flagged string (see STR_CAP) runs a
 * byte-per-iteration loop instead of the decoder: for bytes below 0x80 the
 * decode is the identity, so the array is the same either way. */
function emitRhoStrCharsBody(arrNew: number, arrPush: number): Uint8Array {
  // params: 0 = s, 1 = arrTag
  // locals: 2 = arr, 3 = len, 4 = i, 5 = cp, 6 = step, 7 = b, 8 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(7).fill(ValType.I32)));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(arrNew).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(3);
  // The push sequence is shared: dup the array in place and hand the fresh
  // reference to the owned push (rho_dup pops one stack copy; the leftover
  // copy is the receiver the push consumes).
  const push = (): void => {
    w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(arrPush);
  };
  // ASCII loop: one byte is one character.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_LOCAL_SET).u32(5);
  push();
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  emitUtf8DecodeStep(w, { s: 0, i: 4, len: 3, cp: 5, step: 6, b: 7, ok: 8 });
  // push takes ownership of the scalar and of a dup'd array reference
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(arrPush);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_decode_at(s: i32, i: i32) -> i32`: decode ONE Unicode scalar
 * at byte offset `i` under the chars() decode law (emitUtf8DecodeStep — a
 * byte that cannot join a well-formed sequence yields U+FFFD and consumes
 * exactly one byte) and return it PACKED: bits 0..20 carry the scalar
 * (U+0000..U+10FFFF fits 21 bits), bits 21..23 the byte step (1..4) the
 * caller advances its cursor by. The packing is what lets the no-snapshot
 * `for c in s` loop decode in place with one zero-allocation call per
 * character: the loop masks the scalar out and shifts the step down. No
 * bounds check: the loop's cursor is bounded by the byte length it read at
 * entry, and a decode step never reads past `len` (emitUtf8DecodeStep's
 * `have` guards every continuation byte).
 */
function emitRhoStrDecodeAtBody(dropReceiver: boolean): Uint8Array {
  // params: 0 = s, 1 = i (byte cursor); locals: 2 = len, 3 = cp, 4 = step, 5 = b, 6 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(5).fill(ValType.I32)));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(2);
  emitUtf8DecodeStep(w, { s: 0, i: 1, len: 2, cp: 3, step: 4, b: 5, ok: 6 });
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(21).byte(OP_I32_SHL);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_OR);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_char_at(s: i32, idx: i32, optTypeId: i32, optSize: i32) ->
 * i32`: walks CHARACTER indexes (the positions chars() yields) and builds the
 * Option[char] the map-get path builds; a negative or past-the-end index stays
 * None. Never traps. An ASCII-flagged string (bit 31 of the capacity word,
 * see STR_CAP) skips the walk: the character index is the byte index, one
 * load answers the call. */
function emitRhoStrCharAtBody(): Uint8Array {
  // params: 0 = s, 1 = idx, 2 = optTypeId, 3 = optSize
  // locals: 4 = opt, 5 = len, 6 = i, 7 = cp, 8 = step, 9 = b, 10 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(7).fill(ValType.I32)));
  // The Option is allocated up front under the None packing (variant 1 in
  // the tag word's high half, see ENUM_VARIANT_SHIFT in types.ts).
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_CONST).s32(1 << 16);
  w.byte(OP_I32_ADD); // typeId < 2^16, so add and or agree
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(5);
  // ASCII fast path: idx in [0, len) (unsigned compare — a negative idx is a
  // huge unsigned and stays None, exactly what the walk yields), the byte at
  // STR_DATA + idx is the character. The decode walk reaches the same value:
  // every byte below 0x80 is a well-formed one-byte sequence for itself.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Some(cp): tag word = optTypeId (variant 0), the scalar payload at +12.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  emitUtf8DecodeStep(w, { s: 0, i: 6, len: 5, cp: 7, step: 8, b: 9, ok: 10 });
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  // Some(cp): tag word = optTypeId (variant 0), the scalar payload at +12.
  // The `br 2` leaves the charAt block: depth 0 would exit the if, depth 1
  // would jump to the loop head (a `continue`), only depth 2 ends the walk.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_BR).u32(2);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(8).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_char_at_o(s: i32, idx: i32) -> (tag, cp)` — the INLINE
 * Option[char] flavor of `charAt` (see emitRhoStrCharAtBody's boxed twin for
 * the decode law): the found/not-found answer is the flat tag word (0 =
 * Some, 1 = None) followed by the code point, with no allocation anywhere.
 * The ASCII fast path and the full walk answer (0, cp); a negative or
 * past-the-end index answers (1, 0).
 */
function emitRhoStrCharAtInlineBody(): Uint8Array {
  // params: 0 = s, 1 = idx
  // locals: 2 = tag, 3 = cp, 4 = len, 5 = i, 6 = step, 7 = b, 8 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(7).fill(ValType.I32)));
  // None first (locals start zeroed — the dead payload 0 is already in).
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(4);
  // ASCII fast path: idx in [0, len) (unsigned compare — a negative idx is a
  // huge unsigned and stays None, exactly what the walk yields), the byte at
  // STR_DATA + idx is the character. A non-ASCII string takes the walk's
  // else branch — the two arms are exclusive, so the answer locals carry
  // whichever arm decided.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END).byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  emitUtf8DecodeStep(w, { s: 0, i: 5, len: 4, cp: 3, step: 6, b: 7, ok: 8 });
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  // Some(cp): the flat (0, cp) answer. The `br 2` leaves the charAt block:
  // depth 0 would exit the hit-if, depth 1 would jump to the loop head (a
  // `continue`), only depth 2 ends the walk.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_BR).u32(2);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_chars_count(s: i32) -> i32`: counts the string's Unicode
 * scalar values with the same decode law chars() applies, and consumes `s`.
 * This, not `rho_str_len`'s byte count, is what a `for` over the string
 * yields. An ASCII-flagged string (see STR_CAP) answers with the byte count:
 * for bytes below 0x80 the two counts are the same number. */
function emitRhoStrCharsCountBody(): Uint8Array {
  // params: 0 = s
  // locals: 1 = len, 2 = i, 3 = cp, 4 = step, 5 = count, 6 = b, 7 = ok
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(7).fill(ValType.I32)));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  emitUtf8DecodeStep(w, { s: 0, i: 2, len: 1, cp: 3, step: 4, b: 6, ok: 7 });
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_str_from_bytes(b: i32, strict: i32, optTypeId: i32, optSize: i32)
 * -> i32`: the ONE UTF-8 decoder behind `string.from_bytes` and
 * `string.from_bytes_lossy` — a byte-at-a-time WHATWG/Unicode state machine
 * writing decoded bytes into a fresh `Bytes` buffer through `rho_bytes_push`
 * (growth handled by the buffer itself; the byte loop calls `rho_dup` +
 * the owned push so the buffer's ownership stays balanced — see `pushByte`
 * below). The replacement
 * rule is WHATWG's (the Unicode-recommended practice): one U+FFFD per
 * MAXIMAL ill-formed subsequence — a lead byte that cannot start a sequence
 * (C0, C1, F5..FF) or a bare continuation byte is its own subsequence
 * (`C0 80` yields two replacements), a byte that breaks a pending sequence
 * reprocesses as a fresh lead (`ED A0 80` yields three), and a truncated
 * but well-formed prefix at the end of the buffer is one replacement for
 * the whole pending sequence. `bad` records whether any replacement was
 * emitted: strict mode answers None on it, and builds Some of the decoded
 * string otherwise; lossy always builds the (byte-identical on clean input)
 * string. Both consume the input buffer.
 */
function emitRhoStrFromBytesBody(): Uint8Array {
  // params: 0 = b, 1 = strict, 2 = optTypeId, 3 = optSize
  // i32 locals: 4 = out, 5 = len, 6 = data, 7 = i, 8 = need, 9 = cp,
  //             10 = lo, 11 = hi, 12 = bad, 13 = byte, 14 = dup, 15 = scratch,
  //             16 = k (emitScalar's continuation counter — a local of its
  //             own because local 7 is the live decode index), 17 = ascii
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(14).fill(ValType.I32)));
  const get = (l: number): void => {
    w.byte(OP_LOCAL_GET).u32(l);
  };
  const set = (l: number): void => {
    w.byte(OP_LOCAL_SET).u32(l);
  };
  const con = (v: number): void => {
    w.byte(OP_I32_CONST).s32(v);
  };
  // Push local 13's byte into the out buffer: dup the buffer in place and
  // hand the fresh reference to the owned push. rho_dup pops ONE stack copy
  // and bumps the strong count in place (it never clones); the leftover stack
  // copy is the receiver the owned push consumes and drops, so the buffer
  // keeps its own reference in local 4 across every push.
  const pushByte = (): void => {
    get(4);
    get(4);
    w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
    get(13);
    w.byte(OP_CALL).u32(rt(FN_RHO_BYTES_PUSH));
  };
  const storeFffd = (): void => {
    con(0xef);
    set(13);
    pushByte();
    con(0xbf);
    set(13);
    pushByte();
    con(0xbd);
    set(13);
    pushByte();
  };
  // Write local 9's scalar as 2/3/4 UTF-8 bytes via a shift loop.
  const emitScalar = (): void => {
    // n = cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4  (local 15)
    get(9);
    con(0x800);
    w.byte(OP_I32_LT_S);
    w.byte(OP_IF).byte(BLOCK_VOID);
    con(2);
    set(15);
    w.byte(OP_ELSE);
    get(9);
    con(0x10000);
    w.byte(OP_I32_LT_S);
    w.byte(OP_IF).byte(BLOCK_VOID);
    con(3);
    set(15);
    w.byte(OP_ELSE);
    con(4);
    set(15);
    w.byte(OP_END);
    w.byte(OP_END);
    // lead byte: (0xFF << (8-n)) & 0xFF | cp >> (6*n - 6) — the mask trick
    // makes one expression cover the 2/3/4-byte lead shapes (0xC0/0xE0/0xF0).
    // Operand order matters: cp goes on the stack first so SHR_U computes
    // cp >> (6n-6), not the shift count shifted by cp.
    get(9);
    get(15);
    con(6);
    w.byte(OP_I32_MUL);
    con(6);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_SHR_U);
    con(-1);
    con(8);
    get(15);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_SHL);
    con(0xff);
    w.byte(OP_I32_AND);
    w.byte(OP_I32_OR);
    set(13);
    pushByte();
    // continuation bytes: shift = (n-2-k) * 6 for k = 0..n-2 — n-1 of them.
    // The counter is local 16, NOT the decode index in local 7: a scalar
    // completes mid-buffer and the outer loop must resume where it was.
    con(0);
    set(16);
    w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
    get(16);
    get(15);
    con(1);
    w.byte(OP_I32_SUB);
    w.byte(OP_I32_GE_S);
    w.byte(OP_BR_IF).u32(1);
    con(0x80);
    get(9);
    get(15);
    con(2);
    w.byte(OP_I32_SUB);
    get(16);
    w.byte(OP_I32_SUB);
    con(6);
    w.byte(OP_I32_MUL);
    w.byte(OP_I32_SHR_U);
    con(0x3f);
    w.byte(OP_I32_AND);
    w.byte(OP_I32_OR);
    set(13);
    pushByte();
    get(16);
    con(1);
    w.byte(OP_I32_ADD);
    set(16);
    w.byte(OP_BR).u32(0);
    w.byte(OP_END).byte(OP_END);
  };
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(12);
  set(5);
  get(0);
  w.byte(OP_I32_LOAD).u32(2).u32(20);
  set(6);
  con(0);
  set(7);
  con(0);
  set(8);
  con(0);
  set(9);
  con(0x80);
  set(10);
  con(0xbf);
  set(11);
  con(0);
  set(12);
  // The ASCII flag tracks the max byte: every byte at or above 0x80 clears
  // it, replacements included (the U+FFFD bytes are three such bytes), so
  // "no byte >= 0x80" implies "no replacement" and the two laws coincide.
  con(1);
  set(17);
  w.byte(OP_CALL).u32(rt(FN_RHO_BYTES_NEW));
  set(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  get(7);
  get(5);
  w.byte(OP_I32_GE_S);
  w.byte(OP_BR_IF).u32(1);
  get(6);
  get(7);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_LOAD8_U).u32(0).u32(0);
  set(13);
  get(13);
  con(0x80);
  w.byte(OP_I32_LT_U);
  get(17);
  w.byte(OP_I32_AND);
  set(17);
  get(8);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // need == 0: ASCII passes through, anything else classifies as a lead.
  get(13);
  con(0x80);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  pushByte();
  w.byte(OP_ELSE);
  // lead classification: 2-byte (C2..DF), 3-byte (E0..EF, E0 raises the
  // second-byte floor to A0, ED lowers its ceiling to 9F), 4-byte (F0..F4,
  // F0 raises the floor to 90, F4 lowers the ceiling to 8F).
  get(13);
  con(0xc2);
  w.byte(OP_I32_GE_U);
  get(13);
  con(0xdf);
  w.byte(OP_I32_LE_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(1);
  set(8);
  get(13);
  con(0x1f);
  w.byte(OP_I32_AND);
  set(9);
  con(0x80);
  set(10);
  con(0xbf);
  set(11);
  w.byte(OP_ELSE);
  get(13);
  con(0xe0);
  w.byte(OP_I32_GE_U);
  get(13);
  con(0xef);
  w.byte(OP_I32_LE_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(2);
  set(8);
  get(13);
  con(0x0f);
  w.byte(OP_I32_AND);
  set(9);
  get(13);
  con(0xe0);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(0xa0);
  set(10);
  w.byte(OP_ELSE);
  con(0x80);
  set(10);
  w.byte(OP_END);
  get(13);
  con(0xed);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(0x9f);
  set(11);
  w.byte(OP_ELSE);
  con(0xbf);
  set(11);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  get(13);
  con(0xf0);
  w.byte(OP_I32_GE_U);
  get(13);
  con(0xf4);
  w.byte(OP_I32_LE_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(3);
  set(8);
  get(13);
  con(0x07);
  w.byte(OP_I32_AND);
  set(9);
  get(13);
  con(0xf0);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(0x90);
  set(10);
  w.byte(OP_ELSE);
  con(0x80);
  set(10);
  w.byte(OP_END);
  get(13);
  con(0xf4);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(0x8f);
  set(11);
  w.byte(OP_ELSE);
  con(0xbf);
  set(11);
  w.byte(OP_END);
  w.byte(OP_ELSE);
  con(1);
  set(12);
  storeFffd();
  w.byte(OP_END).byte(OP_END).byte(OP_END).byte(OP_END);
  w.byte(OP_ELSE);
  // need > 0: a continuation byte within [lo, hi] advances the sequence.
  get(13);
  get(10);
  w.byte(OP_I32_GE_U);
  get(13);
  get(11);
  w.byte(OP_I32_LE_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(9);
  con(6);
  w.byte(OP_I32_SHL);
  get(13);
  con(0x3f);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_OR);
  set(9);
  get(8);
  con(1);
  w.byte(OP_I32_SUB);
  set(8);
  con(0x80);
  set(10);
  con(0xbf);
  set(11);
  get(8);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitScalar();
  w.byte(OP_END);
  w.byte(OP_ELSE);
  con(1);
  set(12);
  storeFffd();
  con(0);
  set(8);
  con(0x80);
  set(10);
  con(0xbf);
  set(11);
  get(7);
  con(1);
  w.byte(OP_I32_SUB);
  set(7);
  w.byte(OP_END);
  w.byte(OP_END);
  get(7);
  con(1);
  w.byte(OP_I32_ADD);
  set(7);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  get(8);
  w.byte(OP_IF).byte(BLOCK_VOID);
  con(1);
  set(12);
  storeFffd();
  w.byte(OP_END);
  get(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  // Strict mode with any replacement: None, no string is built — and the out
  // buffer dies here, since the early return never reaches the move below.
  get(1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(12);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(4);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  get(3);
  get(2);
  con(1 << 16);
  w.byte(OP_I32_ADD); // None packing: optTypeId | (1 << 16) — typeId < 2^16
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(15);
  get(15);
  w.byte(OP_RETURN);
  w.byte(OP_END).byte(OP_END);
  // The out buffer's bytes move into the string: exact-length heap object,
  // inline bytes at +20, buffer dropped after the copy.
  get(4);
  w.byte(OP_I32_LOAD).u32(2).u32(12);
  set(5);
  w.byte(OP_I32_CONST).s32(STR_DATA).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(STRING_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(14);
  get(14);
  get(5);
  w.byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  // The capacity word carries the ASCII flag (bit 31, see STR_CAP): the
  // decoder's max-byte tracking is exactly the flag.
  get(14);
  get(5);
  get(17);
  w.byte(OP_IF).byte(ValType.I32);
  w.byte(OP_I32_CONST).s32(STR_ASCII_FLAG);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_END);
  w.byte(OP_I32_OR);
  w.byte(OP_I32_STORE).u32(2).u32(16);
  get(5);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(14);
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_I32_ADD);
  get(4);
  w.byte(OP_I32_LOAD).u32(2).u32(20);
  get(5);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);
  get(4);
  w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
  // Strict mode: wrap the fresh string in Some — the plain alloc already
  // carries variant 0 in the tag word's high half, the string pointer rides
  // the payload slot at +12. Lossy mode returns the string itself.
  get(1);
  w.byte(OP_IF).byte(BLOCK_VOID);
  get(3);
  get(2);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(15);
  get(15);
  get(14);
  w.byte(OP_I32_STORE).u32(2).u32(12);
  get(15);
  w.byte(OP_RETURN);
  w.byte(OP_END);
  get(14);
  w.byte(OP_END);
  return w.bytes;
}


/**
 * Emit `rho_str_into_bytes(s: i32) -> i32`: moves the string's UTF-8 bytes
 * into a fresh `Bytes` buffer and consumes the string. The buffer's capacity
 * is the exact byte count (8 at minimum, the bytes_new invariant), so the
 * result is a full-value Bytes, not a view — later pushes copy-on-grow.
 */
function emitRhoStrIntoBytesBody(): Uint8Array {
  // params: 0 = s; locals: 1 = len, 2 = b, 3 = cap, 4 = data
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(4).fill(ValType.I32)));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_I32_CONST).s32(24).byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(8).byte(OP_I32_GE_U).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(8).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4);
  // The string's bytes are INLINE at +20 (STR_DATA), so the copy source is
  // the address s+20 — not a load from it (Bytes carry a pointer there;
  // strings carry the bytes themselves).
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}




/**
 * Emit `rho_print(fd: i32, s: i32, newline: i32)`: writes the bytes of `s` to
 * the file descriptor through WASI `fd_write`, consumes `s`, and writes a
 * newline when asked. A write that fails or stops makes the module trap.
 */
function emitRhoPrintBody(): Uint8Array {
  // params: 0 = fd, 1 = s, 2 = newline
  // locals: 3 = i, 4 = len, 5 = written
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));

  // Write the iovec in scratch memory (pointer at SCRATCH_IOV, length after it).
  const write = (): void => {
    w.byte(OP_LOCAL_GET).u32(0);
    w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN);
    w.byte(OP_CALL).u32(fnFdWrite);
    // errno != 0
    w.byte(OP_I32_EQZ);
    w.byte(OP_I32_EQZ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_UNREACHABLE);
    w.byte(OP_END);
  };

  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_RETURN).byte(OP_END);

  // for i = 0; i < len; i += written
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);

  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_SUB);
  w.byte(OP_I32_STORE).u32(0).u32(4);
  write();

  // A write that reports nothing would never end the loop.
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(0).byte(OP_I32_LE_S).byte(OP_IF).byte(BLOCK_VOID).byte(OP_UNREACHABLE).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));

  w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(SCRATCH_BYTE).byte(OP_I32_CONST).s32(10).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(SCRATCH_BYTE);
  w.byte(OP_I32_STORE).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_STORE).u32(0).u32(4);
  write();
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The partial-write loop shared by the direct print helpers: the bytes staged
 * at `SCRATCH_PRINT` (the caller has already stored `total` of them) go out
 * through one iovec that advances over whatever the host reports writing, the
 * same way rho_print walks a heap string. A failing or stalled write traps.
 * `param0` is the fd; `total`/`cursor`/`written` are i32 locals.
 */
function emitPrintScratchFlush(w: ByteWriter, total: number, cursor: number, written: number): void {
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(cursor);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(cursor).byte(OP_LOCAL_GET).u32(total).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(SCRATCH_PRINT).byte(OP_LOCAL_GET).u32(cursor).byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_LOCAL_GET).u32(total).byte(OP_LOCAL_GET).u32(cursor).byte(OP_I32_SUB);
  w.byte(OP_I32_STORE).u32(0).u32(4);
  w.byte(OP_LOCAL_GET).u32(0); // fd
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN);
  w.byte(OP_CALL).u32(fnFdWrite);
  w.byte(OP_I32_EQZ);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(written);
  w.byte(OP_LOCAL_GET).u32(written);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_LE_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(cursor).byte(OP_LOCAL_GET).u32(written).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(cursor);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
}

/**
 * `rho_print_i32(fd, v, newline)`, `rho_print_byte(fd, v, newline)` and
 * `rho_print_i64(fd, v: i64, newline)`: the decimal text of `v` (signed like
 * rho_fmt_i32/rho_fmt_i64, unsigned like rho_fmt_byte — the negation wraps, so
 * the most negative value comes out as its unsigned magnitude), then the
 * optional newline, staged in the print scratch and flushed through one
 * fd_write. Nothing is allocated and nothing is dropped; the digits match the
 * formatter's because they run the same division loop.
 */
function emitRhoPrintIntBody(wide: boolean, signed: boolean): Uint8Array {
  // params: 0 = fd, 1 = v (word), 2 = newline
  // locals: 3 = magnitude (word), 4 = length (then the total), 5 = quotient
  //         (word), 6 = digit cursor, 7 = written count
  const w = new ByteWriter();
  const word = wide ? ValType.I64 : ValType.I32;
  w.raw(encodeLocals([word, ValType.I32, word, ValType.I32, ValType.I32]));
  const ltS = wide ? OP_I64_LT_S : OP_I32_LT_S;
  const sub = wide ? OP_I64_SUB : OP_I32_SUB;
  const divU = wide ? OP_I64_DIV_U : OP_I32_DIV_U;
  const remU = wide ? OP_I64_REM_U : OP_I32_REM_U;
  const isZero = (): void => {
    w.byte(wide ? OP_I64_EQZ : OP_I32_EQZ);
  };
  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  const wordConst = (value: number): void => {
    if (wide) w.byte(OP_I64_CONST).s64(BigInt(value));
    else konst(value);
  };

  // magnitude = signed && v < 0 ? -v : v
  if (signed) {
    get(1);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(word);
    wordConst(0);
    get(1);
    w.byte(sub);
    w.byte(OP_ELSE);
    get(1);
    w.byte(OP_END);
    set(3);
  } else {
    get(1);
    set(3);
  }

  // length = number of digits of the magnitude (at least 1), plus the sign
  konst(1);
  set(4);
  get(3);
  wordConst(10);
  w.byte(divU);
  set(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  get(5);
  isZero();
  w.byte(OP_BR_IF).u32(1);
  get(4);
  konst(1);
  w.byte(OP_I32_ADD);
  set(4);
  get(5);
  wordConst(10);
  w.byte(divU);
  set(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);
  if (signed) {
    get(4);
    get(1);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_I32_ADD);
    set(4);
  }

  // Fill from the end, one digit per step, while the magnitude is not zero.
  get(4);
  set(6);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  get(6);
  konst(1);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_TEE).u32(6);
  konst(SCRATCH_PRINT);
  w.byte(OP_I32_ADD);
  konst(48);
  get(3);
  wordConst(10);
  w.byte(remU);
  if (wide) w.byte(OP_I32_WRAP_I64);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  get(3);
  wordConst(10);
  w.byte(divU);
  set(3);
  get(3);
  isZero();
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(0);
  w.byte(OP_END);
  w.byte(OP_END);

  if (signed) {
    get(1);
    wordConst(0);
    w.byte(ltS);
    w.byte(OP_IF).byte(BLOCK_VOID);
    konst(SCRATCH_PRINT);
    konst(45);
    w.byte(OP_I32_STORE8).u32(0).u32(0);
    w.byte(OP_END);
  }

  // The newline rides the same run of bytes, so one fd_write covers both.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
  konst(SCRATCH_PRINT);
  get(4);
  w.byte(OP_I32_ADD);
  konst(10);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  get(4);
  konst(1);
  w.byte(OP_I32_ADD);
  set(4);
  w.byte(OP_END);

  emitPrintScratchFlush(w, 4, 6, 7);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * `rho_print_char(fd, cp, newline)`: the UTF-8 encoding of the code point (an
 * invalid one becomes U+FFFD, exactly like rho_fmt_char), then the optional
 * newline, staged in the print scratch and flushed through one fd_write.
 * Nothing is allocated and nothing is dropped.
 */
function emitRhoPrintCharBody(): Uint8Array {
  // params: 0 = fd, 1 = cp, 2 = newline; locals: 3 = length, 4 = cursor,
  //         5 = written count
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  const get = (local: number): void => {
    w.byte(OP_LOCAL_GET).u32(local);
  };
  const set = (local: number): void => {
    w.byte(OP_LOCAL_SET).u32(local);
  };
  const konst = (value: number): void => {
    w.byte(OP_I32_CONST).s32(value);
  };
  const below = (limit: number): void => {
    get(1);
    konst(limit);
    w.byte(OP_I32_LT_U);
  };
  // *(SCRATCH_PRINT + at) = ((cp >> shift) & mask) | tag
  const byte = (at: number, shift: number, mask: number, tag: number): void => {
    konst(SCRATCH_PRINT + at);
    get(1);
    if (shift > 0) {
      konst(shift);
      w.byte(OP_I32_SHR_U);
    }
    konst(mask);
    w.byte(OP_I32_AND);
    konst(tag);
    w.byte(OP_I32_OR);
    w.byte(OP_I32_STORE8).u32(0).u32(0);
  };

  // An invalid code point (past the last one, or a surrogate) becomes U+FFFD.
  get(1);
  konst(0x10ffff);
  w.byte(OP_I32_GT_U);
  get(1);
  konst(0xd800);
  w.byte(OP_I32_SUB);
  konst(0x200);
  w.byte(OP_I32_LT_U);
  w.byte(OP_I32_OR);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(0xfffd);
  set(1);
  w.byte(OP_END);

  // length = 1, 2, 3 or 4 bytes
  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(1);
  set(3);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(2);
  set(3);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  konst(3);
  set(3);
  w.byte(OP_ELSE);
  konst(4);
  set(3);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);

  below(0x80);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 0, 0xff, 0);
  w.byte(OP_ELSE);
  below(0x800);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 6, 0xff, 0xc0);
  byte(1, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  below(0x10000);
  w.byte(OP_IF).byte(BLOCK_VOID);
  byte(0, 12, 0xff, 0xe0);
  byte(1, 6, 0x3f, 0x80);
  byte(2, 0, 0x3f, 0x80);
  w.byte(OP_ELSE);
  byte(0, 18, 0xff, 0xf0);
  byte(1, 12, 0x3f, 0x80);
  byte(2, 6, 0x3f, 0x80);
  byte(3, 0, 0x3f, 0x80);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);

  // The newline rides the same run of bytes, so one fd_write covers both.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
  konst(SCRATCH_PRINT);
  get(3);
  w.byte(OP_I32_ADD);
  konst(10);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  get(3);
  konst(1);
  w.byte(OP_I32_ADD);
  set(3);
  w.byte(OP_END);

  emitPrintScratchFlush(w, 3, 4, 5);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_read_line() -> i32`: one line of standard input as a string, its
 * trailing newline (and a `\r` of a CRLF pair) stripped; an empty string once
 * the input is exhausted.
 *
 * The line is served from the stdin queue, which earlier calls and the host's
 * `fd_read` refills have filled. Bytes are appended until a `\n` appears or
 * the input ends; a line longer than the queue is spilled into a heap string
 * and continued, so any length reads back whole. The result is built with
 * `rho_alloc_string` (and `rho_str_concat` across spills) and is an ordinary
 * owned string the caller releases.
 */
function emitRhoReadLineBody(concatIdx: number): Uint8Array {
  // locals: 0 = result (string or 0), 1 = len, 2 = newline index (-1 none),
  //         3 = piece, 4 = lineLen, 5 = scratch (index, space, count),
  //         6/7 = shift source/destination while consuming a line
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  // result = 0
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(0);

  w.byte(OP_LOOP).byte(BLOCK_VOID); // $again
  // len = *(INPUT_LEN)
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(1);

  // Scan the queue for a newline; local 2 keeps its index, or -1.
  w.byte(OP_I32_CONST).s32(-1).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5); // i
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // $done
  w.byte(OP_LOOP).byte(BLOCK_VOID); // $scan
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(10).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_SET).u32(2); // nl = i
  w.byte(OP_BR).u32(2); // out through $done
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END); // end $scan
  w.byte(OP_END); // end $done

  // A newline is in the queue: serve the line and return.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  // lineLen = nl; a '\r' directly before the newline goes too
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(13).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_END);
  w.byte(OP_END);
  // A newline that lands on the queue's first byte cuts a spilled line in two:
  // drop the '\r' that the previous spill left at the end of `result`.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_IF).byte(BLOCK_VOID);
  // rl = *(result + STR_LEN)
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(STR_LEN).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(STR_DATA).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_CONST).s32(13).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_STORE).u32(2).u32(STR_LEN);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  // result = alloc(INPUT_BUF, lineLen), or concat(result, that) across a spill
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(4).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(4).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(concatIdx).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_END);
  // Consume the line and its newline: [nl+1, len) moves to the front.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  w.byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // len -= nl + 1; *(INPUT_LEN) = len
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_RETURN);
  w.byte(OP_END); // end if newline found

  // No newline queued: at end of input the rest is the last line.
  w.byte(OP_I32_CONST).s32(INPUT_EOF).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(concatIdx).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  // No bytes at all: still a valid, empty string object.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_I32_CONST).s32(0).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_RETURN);
  w.byte(OP_END); // end if EOF

  // Refill: ask fd 0 for as much as the queue can take.
  w.byte(OP_I32_CONST).s32(INPUT_BUF_CAP).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(5); // space
  // A full queue without a newline: spill it into `result` and keep reading.
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_ALLOC_STRING)).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(concatIdx).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_END);
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_BR).u32(1); // back to $again
  w.byte(OP_END);
  // iovec { INPUT_BUF + len, space }, then fd_read(0, iov, 1, &count)
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV).byte(OP_I32_CONST).s32(INPUT_BUF).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_IOV);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN);
  w.byte(OP_CALL).u32(fnFdRead);
  // A read that fails makes the module trap, like a write that fails.
  w.byte(OP_I32_EQZ).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_UNREACHABLE).byte(OP_END);
  // n = count; nothing read is the end of the input.
  w.byte(OP_I32_CONST).s32(SCRATCH_NWRITTEN).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(INPUT_EOF).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_END);
  // Append: len += n; *(INPUT_LEN) = len
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_I32_CONST).s32(INPUT_LEN).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_BR).u32(0); // back to $again
  w.byte(OP_END); // end $again
  // The loop never falls through; this keeps the Wasm stack valid.
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_live_objects() -> i32`: returns current live heap object count.
 */
function emitRhoLiveObjectsBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit the body of `_start`, the WASI-command wrapper a module with a `main`
 * carries: call `main`, then relay its result to the process exit status
 * through `proc_exit`, truncated to the low byte — the status a POSIX process
 * exposes, and the one `rho run` exits with as well. An i64 result wraps to
 * i32 first; a unit main returns without calling `proc_exit`, which an engine
 * reads as success. In real WASI `proc_exit` never returns; the host shim
 * ends the program the same way, so the trailing `end` is only reached by a
 * unit main.
 */
function emitStartBody(mainIdx: number, ret: WasmVal | "none"): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_CALL).u32(mainIdx);
  if (ret === "i32" || ret === "i64") {
    if (ret === "i64") {
      w.byte(OP_I32_WRAP_I64);
    }
    w.byte(OP_I32_CONST).s32(255);
    w.byte(OP_I32_AND);
    w.byte(OP_CALL).u32(fnProcExit);
  }
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_raw_alloc(size: i32) -> i32`:
 * Allocates `size` bytes (8-byte aligned) for collection buffers — free-list
 * pop when possible, geometric-grow bump (reserving the full class size, like
 * `rho_alloc`) otherwise — zeroing the payload. Does NOT allocate an RC header
 * or increment g_live_objects. The old buffer of a realloc is pushed to the
 * free list by the grow sites, where its exact byte size is at hand (see
 * emitRhoArrayPushBody / emitRhoBytesPushBody / emitHtGrow).
 */
function emitRhoRawAllocBody(): Uint8Array {
  // param: 0 = size; locals: 1 = alignedSize, 2 = ptr, 3 = newEnd, 4 = cur,
  //        5 = class idx, 6 = head addr, 7 = classSize
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(7).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(-8).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(1);

  // classSize = idx < 32 ? __rho_class_size(idx) : alignedSize (see rho_alloc).
  emitSizeClassIndex(w, 1, 5);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(FREE_LIST_CLASSES);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(0x7f); // block type: i32 result
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_CALL).u32(rt(FN_RHO_CLASS_SIZE));
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(7);

  w.byte(OP_BLOCK).byte(BLOCK_VOID);
  emitFreeListPopKnownIdx(w, 5, 2, 6, true); // the raw buffers' table (a gc build)
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_I32_LOAD).u32(2).u32(0);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_BR).u32(1);
  w.byte(OP_END);

  emitBumpPath(w, 2, 7, 3);
  w.byte(OP_END); // end $block

  // Zero [ptr, ptr + alignedSize): word loop under RT_BULK_FILL_MIN bytes, one
  // `memory.fill` above it (hash-table growth reallocates big tables).
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(3);
  emitZeroRange(w, 2, 1, 4, 3);

  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_weak_dup(ptr: i32)`: null-safe increment of weak_rc at ptr + 4. */
function emitRhoWeakDupBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit the builtin part of the dropped-object size recovery shared by
 * `rho_drop` and `rho_weak_drop`: string = align8(20 + cap), arrays/bytes 24,
 * maps/sets 32. The dying object's pointer lives in `ptrL`. Struct/enum/
 * closure tags are handled by their own branches at the call sites. Unknown
 * tags leave 0 (abandon, never misclassify).
 */
function emitBuiltinObjSize(w: ByteWriter, ptrL: number, tagL: number, sizeL: number): void {
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(sizeL);
  // tag == 0: string — cap is fixed at allocation, so 20 + cap is exactly the
  // original request. The capacity word carries the ASCII flag in bit 31
  // (see STR_CAP); masking it off recovers the size the allocator saw.
  w.byte(OP_LOCAL_GET).u32(tagL);
  w.byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_I32_LOAD).u32(2).u32(STR_CAP);
  w.byte(OP_I32_CONST).s32(STR_CAP_MASK);
  w.byte(OP_I32_AND);
  w.byte(OP_I32_CONST).s32(STR_DATA);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(7);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_CONST).s32(-8);
  w.byte(OP_I32_AND);
  w.byte(OP_LOCAL_SET).u32(sizeL);
  w.byte(OP_END);
  // tag - 1 < 3 (unsigned): scalar array (1), heap array (2), bytes (3);
  // byte-packed arrays (10) share the 24-byte object shape.
  w.byte(OP_LOCAL_GET).u32(tagL).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(3).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(sizeL);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(tagL);
  w.byte(OP_I32_CONST).s32(ARRAY_BYTE_TYPE_TAG);
  w.byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_SET).u32(sizeL);
  w.byte(OP_END);
  // tag - 4 < 6 (unsigned): maps (4..7) and sets (8..9)
  w.byte(OP_LOCAL_GET).u32(tagL).byte(OP_I32_CONST).s32(4).byte(OP_I32_SUB);
  w.byte(OP_I32_CONST).s32(6).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_SET).u32(sizeL);
  w.byte(OP_END);
}

/**
 * Emit `rho_weak_drop(ptr: i32)`: null-safe decrement of weak_rc at ptr + 4.
 * If weak_rc == 0 and strong_rc == 0, the object is unreachable through both
 * counts: decrements g_live_objects and pushes the block to its size-class
 * free list (its contents were disposed when the strong count hit zero in
 * `rho_drop`; the raw buffers went back then too).
 */
function emitRhoWeakDropBody(module: IrModule): Uint8Array {
  // param: 0 = ptr; locals: 1 = wrc, 2 = typeTag, 3 = objSize
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  emitNotHeapObject(w, 0);
  w.byte(OP_IF).byte(BLOCK_VOID).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(4).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_TEE).u32(1).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_GLOBAL_GET).u32(GLOBAL_LIVE_OBJECTS).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_GLOBAL_SET).u32(GLOBAL_LIVE_OBJECTS);

  // Recover the block size and recycle it (same law as rho_drop's push).
  // The tag is masked to its low half first: an enum's variant rides the
  // high half (see the drop walk's load), and the compares below match the
  // plain type tag.
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET).byte(OP_I32_CONST).s32(TYPE_TAG_LOW_MASK).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(2);
  emitBuiltinObjSize(w, 0, 2, 3);
  for (const s of [...module.structs, ...(module.cells ?? [])]) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(s.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(s.size).byte(OP_LOCAL_SET).u32(3);
    w.byte(OP_END);
  }
  for (const e of module.enums) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(e.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(e.size).byte(OP_LOCAL_SET).u32(3);
    w.byte(OP_END);
  }
  for (const c of module.closures ?? []) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I32_CONST).s32(c.typeId);
    w.byte(OP_I32_EQ);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_I32_CONST).s32(c.size).byte(OP_LOCAL_SET).u32(3);
    w.byte(OP_END);
  }
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // A gc build states the grown request (align8(objSize) + 8), the same law
  // the death walk's push uses; the registry entry died at the strong death,
  // so the retirement itself needs no registry write.
  if (gcEmit) {
    w.byte(OP_LOCAL_GET).u32(3);
    w.byte(OP_I32_CONST).s32(7);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_CONST).s32(-8);
    w.byte(OP_I32_AND);
    w.byte(OP_I32_CONST).s32(GC_REG_BYTES);
    w.byte(OP_I32_ADD);
    w.byte(OP_LOCAL_SET).u32(3);
  }
  emitFreeListPush(w, 0, 3, 1, 2);
  w.byte(OP_END);

  w.byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_weak_new(ptr: i32) -> i32`: bumps weak_rc, drops strong ref, returns ptr. */
function emitRhoWeakNewBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_WEAK_DUP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_weak_upgrade(ptr: i32, optTypeId: i32, optSize: i32) -> i32`:
 * If ptr != 0 && strong_rc > 0: dup strong_rc, return Option.Some(ptr).
 * Else: return Option.None.
 * Always calls rho_weak_drop(ptr) to consume the argument.
 */
function emitRhoWeakUpgradeBody(): Uint8Array {
  // params: 0 = ptr, 1 = optTypeId, 2 = optSize; local: 3 = optPtr
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  // The shell allocates under the None packing (variant 1 in the tag word's
  // high half, see ENUM_VARIANT_SHIFT in types.ts); Some rewrites the tag
  // word with variant 0 and stores the payload at +12.
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(1 << 16);
  w.byte(OP_I32_ADD); // typeId < 2^16, so add and or agree
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(3);

  // if ptr != 0 && *(ptr + 0) > 0
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(0).byte(OP_I32_NE);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(0).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Some(ptr): tag word = optTypeId (variant 0), payload = ptr at +12
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_ELSE);
  // None: already packed into the tag word at allocation
  w.byte(OP_END);
  w.byte(OP_ELSE);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_WEAK_DROP));
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_eq_borrow(a: i32, b: i32) -> i32`: byte-by-byte string equality without dropping. */
function emitRhoStrEqBorrowBody(): Uint8Array {
  // params: 0 = a, 1 = b; locals: 2 = lenA, 3 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  // if a == b return 1
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(1).byte(OP_RETURN).byte(OP_END);
  // lenA = *(a + 12); if lenA != *(b + 12) return 0
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_TEE).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  // loop i = 0..lenA-1
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(STR_DATA);
  w.byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_I32_CONST).s32(1).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_eq(a: i32, b: i32) -> i32`: compares a and b, drops both, returns 1 or 0. */
function emitRhoStrEqBody(): Uint8Array {
  // params: 0 = a, 1 = b; local: 2 = res
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_STR_EQ_BORROW)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_bytes_eq_borrow(a: i32, b: i32) -> i32`: content equality for two
 * Bytes objects. Unlike a string, whose UTF-8 bytes sit inline at +20, a Bytes
 * object keeps a pointer to its buffer at +20 — the comparisons go through
 * that indirection (the table's slot key is the object pointer, so the table
 * can drop it like any heap key).
 */
function emitRhoBytesEqBorrowBody(): Uint8Array {
  // params: 0 = a, 1 = b; locals: 2 = lenA, 3 = dataA, 4 = dataB, 5 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // if a == b return 1
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(1).byte(OP_RETURN).byte(OP_END);
  // lenA = *(a + 12); if lenA != *(b + 12) return 0
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_TEE).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  // dataA = *(a + 20); dataB = *(b + 20)
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(4);
  // loop i = 0..lenA-1
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_I32_CONST).s32(1).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_bytes_cmp_borrow(a: i32, b: i32) -> i32`: the three-way
 * lexicographic compare behind the `Bytes` ordering operators — -1, 0 or 1
 * by unsigned byte, the shorter operand ordering first on a prefix tie
 * (the standard byte-string order). Reads the buffers through the indirect
 * data pointers the equality twin reads (a Bytes object keeps its buffer
 * pointer at +20); operands borrowed. LOAD8_U is zero-extending, so the
 * byte values compare unsigned through the signed i32 compares directly.
 */
function emitRhoBytesCmpBorrowBody(): Uint8Array {
  // params: 0 = a, 1 = b; locals: 2 = lenA, 3 = dataA, 4 = dataB, 5 = i,
  // 6 = lenB, 7 = n (the common prefix length)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // if a == b return 0
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(0).byte(OP_RETURN).byte(OP_END);
  // lenA = *(a + 12); lenB = *(b + 12); dataA = *(a + 20); dataB = *(b + 20)
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(4);
  // n = min(lenA, lenB): select over (lenA, lenB, lenA < lenB)
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_LT_S).byte(OP_SELECT);
  w.byte(OP_LOCAL_SET).u32(7);
  // loop i = 0..n-1: the first differing byte decides
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_NE).byte(OP_IF).byte(BLOCK_VOID);
  // differing bytes: reload both, the unsigned values sit in 0..256 so the
  // signed compare is the unsigned one
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_LT_S).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(-1).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_I32_CONST).s32(1).byte(OP_RETURN);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  // prefix tie (or equal): the shorter operand orders first
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_LT_S).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(-1).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID).byte(OP_I32_CONST).s32(1).byte(OP_RETURN).byte(OP_END);
  w.byte(OP_I32_CONST).s32(0).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_str_len(s: i32) -> i32`: returns *(s + 12) and drops s. */
function emitRhoStrLenBody(dropReceiver = true): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(1);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/**
 * Slot law for collection elements and map values: a slot holds one value at
 * its static width. Elements whose Wasm representation is i64 or f64 use
 * 8-byte slots (I64/F64_LOAD, I64/F64_STORE, align 3); `byte` elements use
 * byte-packed 1-byte slots (I32_LOAD8_U / I32_STORE8, the Bytes layout —
 * Array[byte] carries its own type tag so the disposal walk recycles the
 * element buffer at cap * 1); everything else keeps the 4-byte word slots.
 * The runtime is monomorphized per width: the `8`-suffixed helper variants
 * carry i64 params/results, the `8f`-suffixed ones f64 params/results and
 * the `1`-suffixed ones the byte-packed array, and the lowerer picks the
 * variant from the static element type at each call site. Helpers whose
 * behavior depends only on the slot byte width (map_new / map_has /
 * map_remove and the `_v8` table-stride marker) stay shared by both wide
 * widths — their name keeps the plain `8`. Both wide widths are scalars —
 * no RC interaction — so the heap dup/drop branches of the 4-byte bodies
 * (dead for i64/f64 anyway, the lowerer passes isHeap = 0) are simply
 * omitted in the wide ones; the byte ones are scalars too (their push/pop
 * bodies share the word shapes at slot size 1).
 */
interface SlotWidth {
  /** Byte width of one slot. */
  size: 1 | 4 | 8;
  /** The slot's Wasm value type ("i32" for word and byte slots, "i64"/"f64" for wide ones). */
  wasm: WasmVal;
  /** True for the byte-packed slot: loads/stores use the 8-bit forms. */
  byte?: boolean;
}

const WORD_SLOT: SlotWidth = { size: 4, wasm: "i32" };
const WIDE_SLOT: SlotWidth = { size: 8, wasm: "i64" };
const F64_SLOT: SlotWidth = { size: 8, wasm: "f64" };
/** Group members keep their real f32 width (loads/stores and the ABI). */
const F32_SLOT: SlotWidth = { size: 4, wasm: "f32" };
/** Array[byte] storage: one byte per element (the Bytes layout), byte loads/stores. */
const BYTE_SLOT: SlotWidth = { size: 1, wasm: "i32", byte: true };

/** Load one slot value; the slot address is already on the stack. */
function emitSlotLoad(w: ByteWriter, slot: SlotWidth, offset = 0): void {
  if (slot.byte === true) {
    w.byte(OP_I32_LOAD8_U).u32(0).u32(offset >>> 0);
    return;
  }
  const ld = loadOp(slot.wasm);
  w.byte(ld.op).u32(ld.align).u32(offset >>> 0);
}

/** Store one slot value; address and value are already on the stack. */
function emitSlotStore(w: ByteWriter, slot: SlotWidth, offset = 0): void {
  if (slot.byte === true) {
    // The store keeps only the value's low byte — the same eight bits the
    // byte masking law produces, so the stored element is the byte value.
    w.byte(OP_I32_STORE8).u32(0).u32(offset >>> 0);
    return;
  }
  const st = storeOp(slot.wasm);
  w.byte(st.op).u32(st.align).u32(offset >>> 0);
}

/** Emit `rho_array_new(typeTag: i32) -> i32`: 24-byte object, cap=4, len=0, data=raw_alloc(cap * slotSize). */
function emitRhoArrayNewBody(slot: SlotWidth): Uint8Array {
  // param: 0 = typeTag; local: 1 = ptr
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(4).byte(OP_I32_STORE).u32(2).u32(16); // cap = 4
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(4 * slot.size).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(20); // data
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_new_cap(typeTag: i32, n: i32) -> i32`: the `Array.new(n)`
 * constructor — the plain form's 24-byte object, still EMPTY (rho has no
 * default value for a generic T to fill it with), with the data buffer sized
 * for the requested capacity instead of the 4-slot starter. The clamp keeps
 * every downstream invariant the plain form owns: n below the starter
 * (including negative counts — the checker only pins i32, not sign) lands on
 * the same cap-4 object the plain form allocates, so the doubled growth, the
 * free-list law and the disposal walk's "free cap * stride bytes" recovery
 * hold unchanged, and `push` needs no new guard. Capacity is never observable
 * from rho code — only through the amortized push growth, which respects it
 * by construction (the next growth doubles the requested cap). A count whose
 * byte product leaves i32 behaves exactly as `Bytes.new` of the same
 * magnitude does (the allocation itself is the shared edge).
 */
function emitRhoArrayNewCapBody(slot: SlotWidth): Uint8Array {
  // params: 0 = typeTag, 1 = n; locals: 2 = ptr, 3 = cap
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  // cap = n < 4 ? 4 : n — an i32-result if (block type 0x7f) leaves the
  // picked value on the stack for the store that follows.
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(4);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(16); // cap
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(20); // data
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_*_fill_new(tag?, byte: i32, n: i32) -> i32`: the bulk-fill twin
 * of `rho_array_new` / `rho_bytes_new` (bulkfill.ts). Allocates the object
 * exactly like the ordinary allocation (rho_alloc(24, tag), data =
 * rho_raw_alloc(cap * stride), cap starting at the same initial capacity) and
 * paints data[0 .. len*stride) with one `memory.fill` of the value byte.
 * len = max(0, n) — the counting loop the recognition replaced ran exactly
 * max(0, n) pushes; cap = max(len, initCap) keeps the disposal walk's
 * "free cap * stride bytes" law true for the real allocation size, so later
 * pushes behave identically (only their growth timing differs — allocation
 * timing is not observable).
 */
function emitRhoFillNewBody(stride: number, withTag: boolean, initCap: number): Uint8Array {
  // params: [tag] byte n; locals: ptr, len, cap, data
  const byteL = withTag ? 1 : 0;
  const nL = byteL + 1;
  const ptrL = nL + 1;
  const lenL = nL + 2;
  const capL = nL + 3;
  const dataL = nL + 4;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // len = n > 0 ? n : 0
  w.byte(OP_LOCAL_GET).u32(nL).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(nL).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(lenL);
  // cap = len < initCap ? initCap : len
  w.byte(OP_I32_CONST).s32(initCap).byte(OP_LOCAL_GET).u32(lenL).byte(OP_LOCAL_GET).u32(lenL).byte(OP_I32_CONST).s32(initCap).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(capL);
  // ptr = rho_alloc(24, tag)
  w.byte(OP_I32_CONST).s32(24);
  if (withTag) {
    w.byte(OP_LOCAL_GET).u32(0);
  } else {
    w.byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  }
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(ptrL);
  // data = rho_raw_alloc(cap * stride)
  w.byte(OP_LOCAL_GET).u32(capL).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(dataL);
  // memory.fill(data, byte, len * stride); a zero length fills nothing
  // (memory.fill takes ONE memory-index immediate — unlike memory.copy's two).
  w.byte(OP_LOCAL_GET).u32(dataL).byte(OP_LOCAL_GET).u32(byteL).byte(OP_LOCAL_GET).u32(lenL).byte(OP_I32_CONST).s32(stride).byte(OP_I32_MUL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_FILL).byte(0x00);
  // len / cap / data, then the object.
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(lenL).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(capL).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(ptrL).byte(OP_LOCAL_GET).u32(dataL).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(ptrL);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_fill_val{1,8,8f}(tag: i32, value, n: i32) -> i32`: the
 * `Array.new(count, fill)` constructor — the bulk-fill twin's object law
 * (`rho_alloc(24, tag)`, `cap = max(len, 4)`, `data = rho_raw_alloc(cap *
 * stride)`, `len = max(0, n)`) with a slot-store loop instead of one
 * `memory.fill`: `fill` may be ANY value (a non-uniform bit pattern is not
 * expressible as a fill byte), so each slot takes a full-width store of the
 * same value. The lowerer traps a negative count at the call site (the
 * located record — a length is not a hint), so `n` arrives non-negative and
 * the `max(0, n)` guard is dead code kept for the object law's shape. Value
 * elements only: the heap-typed fill (string/enum/tuple slots sharing one
 * object) rides `rho_array_fill_val_h`, whose loop takes a reference per
 * slot.
 */
function emitRhoFillValBody(slot: SlotWidth): Uint8Array {
  // params: 0 = tag, 1 = value (slot.wasm), 2 = n; locals: 3 = ptr, 4 = len,
  // 5 = cap, 6 = data, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // len = n > 0 ? n : 0
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(4);
  // cap = len < 4 ? 4 : len
  w.byte(OP_I32_CONST).s32(4).byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(5);
  // ptr = rho_alloc(24, tag); data = rho_raw_alloc(cap * slot.size)
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(6);
  // len / cap / data into the object header.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(20);
  // data[i * slot.size] = value for i in 0..len.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  emitSlotStore(w, slot);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_fill_val_h(tag: i32, value: i32, n: i32) -> i32`: the
 * word-slot fill for HEAP-typed fill values (string, enum, tuple). Every slot
 * holds the SAME object, so the ownership the caller transferred (one strong
 * reference) becomes one strong reference per slot: slot 0 takes the
 * caller's, every later slot takes a `rho_dup`. A zero length leaves nothing
 * to hold the caller's reference, so the helper drops it — the balanced law
 * the disposal walk reads back when it drops each slot. Only word slots can
 * be heap-typed, so this helper has no `1`/`8`/`8f` twins.
 */
function emitRhoFillValHeapBody(): Uint8Array {
  // params: 0 = tag, 1 = value, 2 = n; locals: 3 = ptr, 4 = len, 5 = cap,
  // 6 = data, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // len = n > 0 ? n : 0
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(4);
  // cap = len < 4 ? 4 : len
  w.byte(OP_I32_CONST).s32(4).byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(5);
  // ptr = rho_alloc(24, tag); data = rho_raw_alloc(cap * 4)
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(6);
  // len / cap / data into the object header.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(20);
  // len == 0: nothing owns the caller's reference — drop it here.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  // data[i * 4] = (i == 0 ? value : dup(value)) for i in 0..len.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_EQZ).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_bytes_copy(dst, src, dOff, sOff, n)`: the bulk-copy twin of the
 * scalar `dst[dOff + i] = src[sOff + i]` counting loop (bulkcopy.ts). The
 * recognition fires only where the bounds law proved every touched byte
 * in-bounds, so with `n > 0` neither side traps; `n <= 0` returns before any
 * address is formed — a zero-iteration scalar loop dereferenced nothing.
 *
 * The one semantic care is overlap: `memory.copy` is a memmove (it copies
 * through an implicit snapshot) while the scalar ascending loop reads and
 * writes byte by byte. They agree everywhere except the direction where the
 * scalar's own earlier stores clobber its reads — destination window above
 * the source window, overlapping — where the scalar SMEARS and memmove does
 * not. That exact case takes a byte loop with the scalar's own order (the
 * same addresses, the same sequence), so every fire is byte-exact against
 * its scalar twin; everything else takes the one bulk instruction. The u32
 * compares are exact within the reachable heap (both windows are proven
 * resident object ranges, no interval wraps).
 */
function emitRhoBytesCopyBody(): Uint8Array {
  // params: 0 = dst, 1 = src, 2 = dOff, 3 = sOff, 4 = n; locals: 5 = d, 6 = s, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(6);
  // The smear case: d > s && d < s + n (unsigned — both windows are live
  // object ranges, so the wrapped corner is unreachable).
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_GT_U);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_ADD).byte(OP_I32_LT_U);
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // The scalar twin's own order: for i in 0..n { mem[d + i] = mem[s + i] }.
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_U).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_ELSE);
  // Disjoint or destination-below-source: memmove equals the scalar.
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_bytes_fill(dst, dOff, val, n)`: the bulk-fill twin of the
 * scalar `dst[dOff + i] = v` counting loop (bulkcopy.ts). One memory.fill of
 * the value's low byte over the proven-in-bounds window — the scalar's
 * `i32.store8` keeps exactly the same low eight bits. `n <= 0` returns before
 * any address is formed, so the rewrite can never add a trap the scalar loop
 * (which ran zero iterations and dereferenced nothing) did not have.
 */
function emitRhoBytesFillBody(): Uint8Array {
  // params: 0 = dst, 1 = dOff, 2 = val, 3 = n; no locals
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_FILL).byte(0x00);
  w.byte(OP_END);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_push(a: i32, v)`: appends v, growing cap*2 if needed, drops
 * a. With `dropReceiver` false (the `_b` borrowed-receiver variants) the body
 * is identical except it leaves the receiver's reference with the caller: the
 * RC pass only picks a borrowed variant when the receiver local provably stays
 * owned across the call, so no drop must happen here.
 */
function emitRhoArrayPushBody(slot: SlotWidth, dropReceiver = true): Uint8Array {
  // params: 0 = a, 1 = v (i32 word slot / i64 wide slot)
  // locals: 2 = len, 3 = cap, 4 = data, 5 = newCap, 6 = newData, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(4);

  // if len >= cap: grow. Small tables go through the word loop, larger ones
  // through one bulk-memory copy (see RT_BULK_COPY_MIN).
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN / slot.size).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6); // dst = newData
  w.byte(OP_LOCAL_GET).u32(4); // src = data
  w.byte(OP_LOCAL_GET).u32(2); // len bytes = len * slotSize
  w.byte(OP_I32_CONST).s32(slot.size);
  w.byte(OP_I32_MUL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  emitSlotLoad(w, slot);
  emitSlotStore(w, slot);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  // The old buffer (cap * slotSize bytes) goes back to its free list. Byte
  // slots state cap * 1, so the 4-byte starter buffer lands below the
  // 16-byte minimum class: guard it explicitly (like rho_bytes_push and the
  // drop walk's bytes branch) instead of relying on the bump reservation
  // reserving the full class — a block is never listed at a class above what
  // the stated size proves it can hold.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(7);
  if (slot.byte === true) {
    w.byte(OP_LOCAL_GET).u32(7);
    w.byte(OP_I32_CONST).s32(16);
    w.byte(OP_I32_LT_U);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_ELSE);
    emitFreeListPush(w, 4, 7, 3, 7, true); // the old raw data buffer
    w.byte(OP_END);
  } else {
    emitFreeListPush(w, 4, 7, 3, 7, true); // the old raw data buffer
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_END);

  // data[len] = v; len += 1
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(1);
  emitSlotStore(w, slot);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(12);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_trap(kind: i32, index: i32, length: i32, offset: i32, msgPtr:
 * i32, msgLen: i32)`: fill the fixed trap record (ir.ts) with the failing
 * operation's operands, source position and — for the assertion kinds — the
 * message's pool address and byte length, then trap. The kind word goes last,
 * so a host that reads kind != 0 after the trap sees a complete record. One
 * writer serves every trap kind — out-of-bounds, OOM, division fault, depth
 * overflow and failed assertion all report through this same helper.
 */
function emitRhoTrapBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([]));
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 4).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 8).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 12).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 16).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR + 20).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_UNREACHABLE);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `__rho_assert_template(s: i32, offset: i32)`: the interpolated-message
 * half of the assertion trap. The caller has already lowered the message
 * template into the heap string `s` — static parts from the pool, values
 * formatted exactly as an ordinary `"${...}"` prints them — and this helper
 * hands it to the same record the pool path writes: kind 5, zero operands,
 * the call site's offset, and msgPtr/msgLen pointed at `s`'s inline bytes
 * (data at +20, length at +12 — the string object layout). The bytes stay
 * readable after the trap because the trap abandons the object the way it
 * abandons every frame; the record contract ("absolute message address plus
 * byte length") is unchanged, so every host prints the formatted text
 * without knowing templates exist. `s` is intentionally not dropped: the
 * `unreachable` that follows `__rho_trap` ends the run.
 */
function emitRhoAssertTemplateBody(indexOfTrap: number): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32])); // local 2 = len
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_I32_CONST).s32(TRAP_KIND_ASSERT);
  w.byte(OP_I32_CONST).s32(0); // index: the assertion family carries no operands
  w.byte(OP_I32_CONST).s32(0); // length
  w.byte(OP_LOCAL_GET).u32(1); // offset: the assert call site
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(20).byte(OP_I32_ADD); // msgPtr: the inline data
  w.byte(OP_LOCAL_GET).u32(2); // msgLen
  w.byte(OP_CALL).u32(indexOfTrap);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * The bounds check every checked element access performs: load the collection
 * length (+12, the same slot every collection carries), compare the index
 * against it with `i32.ge_u` — unsigned, so a negative index wraps to a huge
 * value and traps too, and index == length is out of bounds as well — and
 * branch to the cold trap path when the index is past the end. The hot path
 * stays load-compare-branch-not-taken; the cold path calls `__rho_trap` with
 * the out-of-bounds kind, the index, the length, and the source offset, which
 * is either the call site's span start passed as a constant (`offset`) or the
 * value the caller staged in the g_trap_offset global (`"staged"` — the
 * shared runtime helpers cannot know their call site).
 *
 * `lenL` names a local already holding the length (the loop-invariant hoist
 * in hoist.ts): both the compare and the trap record read it instead of
 * re-loading +12 from the receiver. The hoist only fires where the length
 * provably cannot change across the loop, so every value the check produces
 * — including the trap record's length word — is the one the header load
 * would have read.
 */
function emitBoundsCheck(w: ByteWriter, idxL: number, recvL: number, offset: number | "staged", lenL?: number): void {
  // The length operand: a hoisted loop-invariant local when the site has
  // one, otherwise the +12 header load through the receiver.
  const len = (): void => {
    if (lenL !== undefined) {
      w.byte(OP_LOCAL_GET).u32(lenL);
    } else {
      w.byte(OP_LOCAL_GET).u32(recvL);
      w.byte(OP_I32_LOAD).u32(2).u32(12);
    }
  };
  w.byte(OP_LOCAL_GET).u32(idxL);
  len();
  w.byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(TRAP_KIND_INDEX_OOB);
  w.byte(OP_LOCAL_GET).u32(idxL);
  len();
  if (offset === "staged") {
    w.byte(OP_GLOBAL_GET).u32(GLOBAL_TRAP_OFFSET);
  } else {
    w.byte(OP_I32_CONST).s32(offset);
  }
  // An element access has no assertion message: the record's msgPtr/msgLen
  // words stay 0.
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  w.byte(OP_END);
}

/**
 * The WINDOW bounds check of a SIMD load/store: the access needs the whole
 * window inside the collection, so it traps unless
 * `idx + width <= len` holds — spelled as two unsigned compares to stay
 * exact at every boundary:
 * - `len < width`: the collection cannot hold one window; trap always (the
 *   subtraction below would wrap),
 * - `idx >= len - (width - 1)`: the window's tail would run past the end.
 * A scalar-style single `idx >= len` compare would let `idx = len - 1` read
 * `width - 1` elements past the last one; a `idx + width > len` spelling
 * wraps for huge indices. The trap record reports the index, the length and
 * the site's source offset exactly like the scalar check does.
 */
function emitWindowBoundsCheck(
  w: ByteWriter,
  idxL: number,
  recvL: number,
  offset: number | "staged",
  width: number,
  lenL?: number,
): void {
  const len = (): void => {
    if (lenL !== undefined) {
      w.byte(OP_LOCAL_GET).u32(lenL);
    } else {
      w.byte(OP_LOCAL_GET).u32(recvL);
      w.byte(OP_I32_LOAD).u32(2).u32(12);
    }
  };
  const trap = (): void => {
    w.byte(OP_I32_CONST).s32(TRAP_KIND_INDEX_OOB);
    w.byte(OP_LOCAL_GET).u32(idxL);
    len();
    if (offset === "staged") {
      w.byte(OP_GLOBAL_GET).u32(GLOBAL_TRAP_OFFSET);
    } else {
      w.byte(OP_I32_CONST).s32(offset);
    }
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  };
  // len <u width -> always trap.
  len();
  w.byte(OP_I32_CONST).s32(width);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(TRAP_KIND_INDEX_OOB);
  w.byte(OP_LOCAL_GET).u32(idxL);
  len();
  if (offset === "staged") {
    w.byte(OP_GLOBAL_GET).u32(GLOBAL_TRAP_OFFSET);
  } else {
    w.byte(OP_I32_CONST).s32(offset);
  }
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_I32_CONST).s32(0);
  w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  w.byte(OP_END);
  // idx >=u len - (width - 1) -> trap.
  w.byte(OP_LOCAL_GET).u32(idxL);
  len();
  w.byte(OP_I32_CONST).s32(width - 1);
  w.byte(OP_I32_SUB);
  w.byte(OP_I32_GE_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  trap();
  w.byte(OP_END);
}

/**
 * Whether the instruction is a plain integer division or remainder — the one
 * binop shape whose wasm instruction can trap. Byte division lowers as i32
 * (with the result mask) and qualifies; float `/` never traps and does not.
 */
function isPlainIntegerDivision(instr: IrInstr): boolean {
  return (
    instr.k === "binop" &&
    // udiv/urem (the unsigned-view methods) fault on a zero divisor exactly
    // like the signed pair, so they take the same guard; their MIN/-1 corner
    // does not exist unsigned (see the overflowPossible computation below).
    (instr.op === "div" || instr.op === "rem" || instr.op === "udiv" || instr.op === "urem") &&
    (instr.wasm === "i32" || instr.wasm === "i64")
  );
}

/**
 * The division checks every plain i32/i64 `/` or `%` performs BEFORE the raw
 * wasm instruction: a zero divisor makes `div_s`/`rem_s` trap on every
 * engine, and the signed `/` has a second trap corner — `MIN / -1`, whose
 * quotient MIN does not fit the width (the remainder never overflows:
 * `MIN % -1` is 0, so `rem` sites take only the zero check). A masked (byte)
 * division skips the overflow check outright: both operands are proven
 * 0..255 by the byte masking law, so the overflow pair is unreachable there.
 *
 * Each cold path calls `__rho_trap` with kind 3, the divisor's low 32 bits
 * (an i64 divisor rides its low word — a zero divisor still reads 0), the
 * dividend's low 32 bits, the division site's source offset, and no message.
 * The hot path stays two loads and a compare (one more for the overflow
 * corner) ahead of the division.
 */
function emitDivChecks(
  w: ByteWriter,
  lhsL: number,
  rhsL: number,
  is64: boolean,
  overflowPossible: boolean,
  offset: number,
): void {
  const trapCall = (): void => {
    w.byte(OP_I32_CONST).s32(TRAP_KIND_DIV_FAULT);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    if (is64) w.byte(OP_I32_WRAP_I64);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    if (is64) w.byte(OP_I32_WRAP_I64);
    w.byte(OP_I32_CONST).s32(offset);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  };
  // divisor == 0
  w.byte(OP_LOCAL_GET).u32(rhsL);
  w.byte(is64 ? OP_I64_EQZ : OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  trapCall();
  w.byte(OP_END);
  if (!overflowPossible) return;
  // dividend == MIN && divisor == -1
  w.byte(OP_LOCAL_GET).u32(lhsL);
  if (is64) {
    w.byte(OP_I64_CONST).s64(-(1n << 63n));
    w.byte(OP_I64_EQ);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_CONST).s64(-1n);
    w.byte(OP_I64_EQ);
  } else {
    w.byte(OP_I32_CONST).s32(-2147483648);
    w.byte(OP_I32_EQ);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I32_CONST).s32(-1);
    w.byte(OP_I32_EQ);
  }
  w.byte(OP_I32_AND);
  w.byte(OP_IF).byte(BLOCK_VOID);
  trapCall();
  w.byte(OP_END);
}

/**
 * The debug build's integer overflow check (trap kind 9), emitted AFTER the
 * raw add/sub/mul: wasm's `+`/`-`/`*` wrap by contract and never fault, so
 * the wrapped result is what the test reads. `resL` holds the wrapped result
 * (the binop case tees it into its destination slot first), `lhsL`/`rhsL`
 * the operands. Every scheme below is exact at the extremes — MIN/MAX
 * crossing every boundary — and the tests pin each one there.
 *
 * Per-op scheme and cost (all costs are the DEBUG build's; release never
 * runs any of this):
 * - add: `overflow = ((lhs ^ res) & (rhs ^ res)) < 0` — the result's sign
 *   differs from BOTH operands' signs. Exact: opposite-sign operands can
 *   never wrap (|sum| < 2^(w-1) in absolute value), so a wrap requires
 *   same-sign operands, and then the only way the wrapped value's sign
 *   differs from that shared sign is the true sum leaving the width.
 *   Cost: 5 instructions (two XOR, one AND, one signed compare), no branch
 *   until the trap.
 * - sub: `overflow = ((lhs ^ rhs) & (lhs ^ res)) < 0` — the operands
 *   disagree in sign AND the result flips lhs's sign. Exact by the mirror
 *   argument: same-sign operands cannot wrap, and an opposite-sign pair
 *   wraps exactly when the result leaves lhs's sign.
 *   Cost: 5 instructions.
 * - mul (i32): 64-bit widening — `t = sext64(lhs) * sext64(rhs)` is the
 *   exact product, and it fits i32 exactly when bits 31..63 of `t` are all
 *   the sign of bit 31. `u = (t >>s 31) + 1` reads 1 for a non-negative
 *   exact product (high bits 0) and 0 for a negative one (high bits all
 *   1); any other pattern means stray magnitude bits, and `(u64)u >u 1` is
 *   the whole test. No division, no branches but the trap's.
 *   Cost: one i64 multiply plus 7 cheap instructions.
 * - mul (i64): no 128-bit lane exists, so the check probes with a division:
 *   `overflow = (lhs != 0 && rhs != 0) && (rhs == -1 ? lhs == MIN : res /
 *   rhs != lhs)`. Exact: a zero operand makes the product 0 (in range); the
 *   `rhs == -1` corner answers on the MIN compare instead of dividing (that
 *   is the one pair whose quotient MIN/-1 would fault, and its product MIN
 *   IS a wrap); every other rhs makes `res / rhs` fault-free, an exact
 *   product returns lhs exactly, and a wrapped product differs from the
 *   true one by a nonzero multiple of 2^64 — with |lhs| < 2^64 no
 *   truncating division can map it back onto lhs, so the disagreement is
 *   total. Cost: ~12 wrapper instructions AND one i64 division on every
 *   non-zero debug multiply — the widest check of the four, and the reason
 *   debug builds are for debugging.
 */
function emitOverflowCheck(
  w: ByteWriter,
  resL: number,
  lhsL: number,
  rhsL: number,
  is64: boolean,
  op: "add" | "sub" | "mul",
  offset: number,
): void {
  const trapCall = (): void => {
    // The division fault's record shape: the right operand's low 32 bits in
    // `index`, the left operand's low 32 bits in `length` (an i64 operand
    // wraps its low word — still enough to recognize the pair), and the
    // operator site the lowering stamped.
    w.byte(OP_I32_CONST).s32(TRAP_KIND_INT_OVERFLOW);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    if (is64) w.byte(OP_I32_WRAP_I64);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    if (is64) w.byte(OP_I32_WRAP_I64);
    w.byte(OP_I32_CONST).s32(offset);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_I32_CONST).s32(0);
    w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
  };
  if (op === "mul" && !is64) {
    // i32 mul via 64-bit widening: exact product, then the high-bits check.
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_I64_EXTEND_I32_S);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_EXTEND_I32_S);
    w.byte(OP_I64_MUL);
    w.byte(OP_I64_CONST).s64(31n);
    w.byte(OP_I64_SHR_S);
    w.byte(OP_I64_CONST).s64(1n);
    w.byte(OP_I64_ADD);
    w.byte(OP_I64_CONST).s64(1n);
    w.byte(OP_I64_GT_U);
    w.byte(OP_IF).byte(BLOCK_VOID);
    trapCall();
    w.byte(OP_END);
    return;
  }
  if (op === "mul" && is64) {
    // i64 mul: the guarded division probe. The zero-operand exit and the
    // rhs == -1 ternary keep the probe's divisor out of both wasm div trap
    // corners (zero, and MIN / -1).
    w.byte(OP_BLOCK).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_I64_EQZ);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_EQZ);
    w.byte(OP_I32_OR);
    w.byte(OP_BR_IF).u32(0);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_CONST).s64(-1n);
    w.byte(OP_I64_EQ);
    w.byte(OP_IF).byte(0x7f); // if (result i32)
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_I64_CONST).s64(-(1n << 63n));
    w.byte(OP_I64_EQ);
    w.byte(OP_ELSE);
    w.byte(OP_LOCAL_GET).u32(resL);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_I64_DIV_S);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_I64_NE);
    w.byte(OP_END);
    w.byte(OP_I32_EQZ);
    w.byte(OP_BR_IF).u32(0);
    trapCall();
    w.byte(OP_END);
    return;
  }
  // add / sub: the sign-change test, in the operation's own width.
  const xor = is64 ? OP_I64_XOR : OP_I32_XOR;
  const and = is64 ? OP_I64_AND : OP_I32_AND;
  const ltS = is64 ? OP_I64_LT_S : OP_I32_LT_S;
  if (op === "add") {
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_LOCAL_GET).u32(resL);
    w.byte(xor);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(OP_LOCAL_GET).u32(resL);
    w.byte(xor);
  } else {
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_LOCAL_GET).u32(rhsL);
    w.byte(xor);
    w.byte(OP_LOCAL_GET).u32(lhsL);
    w.byte(OP_LOCAL_GET).u32(resL);
    w.byte(xor);
  }
  w.byte(and);
  w.byte(is64 ? OP_I64_CONST : OP_I32_CONST);
  if (is64) w.s64(0n);
  else w.s32(0);
  w.byte(ltS);
  w.byte(OP_IF).byte(BLOCK_VOID);
  trapCall();
  w.byte(OP_END);
}

/**
 * Emit `rho_array_pop(a: i32) -> slot`: decrements len, returns data[len],
 * drops a. Popping an empty array is out of bounds too (len - 1 wraps), so
 * the checked body compares the new length against the old one before the
 * store — the record then reads "index -1 out of bounds (length 0)".
 */
function emitRhoArrayPopBody(slot: SlotWidth, dropReceiver = true, checked = true): Uint8Array {
  // param: 0 = a; locals: 1 = newLen (i32), 2 = val (slot width)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, valTypeByte(slot.wasm)]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  if (checked) {
    // The old length is still in memory (the store below has not run), so the
    // trap's length operand reads the pre-pop count.
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(slot.size).byte(OP_I32_MUL).byte(OP_I32_ADD);
  emitSlotLoad(w, slot);
  w.byte(OP_LOCAL_SET).u32(2);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Element access and Array length have no runtime bodies: every call site
 * expands in place (the section below). The bodies the expansions must
 * reproduce — address arithmetic, the staged bounds check, the receiver
 * drop, the heap element's dup or the overwritten element's drop — are
 * pinned by the inline-access tests, and the demand-driven inclusion treats
 * an inlined site as calling `rho_dup` / `rho_drop` / `__rho_trap` directly.
 * The pop and Bytes-get helpers below stay runtime calls (pop has no
 * in-place expansion), and the bytes/map/set length trio keeps its one
 * shared body.
 */

// ---------------------------------------------------------------------------
// Inline value-struct arrays — the group family (`...g` + width letters).
//
// An `Array[T]` whose T is a value struct (or a fixed array) stores elements
// INLINE in the array's own data buffer, one packed group per element, at
// the layout `grouparray.ts` computes (stride = aligned sizeof(T), never
// below one word). The family mirrors the scalar slots' runtime law: new and
// new_cap share the scalar object law (24-byte object, cap-4 starter,
// cap*stride buffer — the bodies take the stride through a plain SlotWidth),
// push carries the growth law (double, copy, recycle the old buffer at
// cap*stride), pop reads the last element member-wise, and get/set are real
// runtime calls with multi-value results — the scalar twins expand in place,
// but a group's multi-word copy-out has no single-slot expansion shape, so
// the family owns bodies. Members carry no RC words: nothing per element
// exists beyond the bytes, the disposal walk sees exactly the array's own
// object (the shared scalar-array tag), and the buffer recycles understated
// at cap*4 — safe because the stride is never below 4 (the free-list law
// only forbids overstating).
// ---------------------------------------------------------------------------

/** The load/store width one group member's wasm type speaks (f32 keeps its real width in the group family). */
function groupMemberSlot(wasm: WasmVal): SlotWidth {
  switch (wasm) {
    case "i64":
      return WIDE_SLOT;
    case "f32":
      return F32_SLOT;
    case "f64":
      return F64_SLOT;
    default:
      return WORD_SLOT;
  }
}

/** Emit `rho_array_newg<sig>(tag: i32) -> i32` — the scalar object law at the group stride. */
function emitGroupArrayNewBody(layout: GroupArrayLayout): Uint8Array {
  return emitRhoArrayNewBody({ size: layout.stride, wasm: "i32" } as SlotWidth);
}

/** Emit `rho_array_new_capg<sig>(tag: i32, n: i32) -> i32` — the scalar cap law at the group stride. */
function emitGroupArrayNewCapBody(layout: GroupArrayLayout): Uint8Array {
  return emitRhoArrayNewCapBody({ size: layout.stride, wasm: "i32" } as SlotWidth);
}

/** Emit `rho_array_pushg<sig>(a: i32, <members>)` — the growth law, then a member-wise store. */
function emitGroupArrayPushBody(layout: GroupArrayLayout): Uint8Array {
  const n = layout.members.length;
  // params: 0 = a, 1..n = members; locals: len, cap, data, newCap, newData, i, base
  const LEN = n + 1;
  const CAP = n + 2;
  const DATA = n + 3;
  const NEWCAP = n + 4;
  const NEWDATA = n + 5;
  const I = n + 6;
  const BASE = n + 7;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(LEN);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(CAP);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(DATA);

  // if len >= cap: grow — newCap = cap*2, newData = raw_alloc(newCap * stride),
  // the live prefix copies bulk or member-wise, the old buffer (cap * stride
  // bytes, always >= the 16-byte minimum class) goes back to its free list.
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_CONST).s32(2).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(NEWCAP);
  w.byte(OP_LOCAL_GET).u32(NEWCAP).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(NEWDATA);
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN / layout.stride).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(NEWDATA);
  w.byte(OP_LOCAL_GET).u32(DATA);
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL);
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  for (const m of layout.members) {
    w.byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
    w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD);
    emitSlotLoad(w, groupMemberSlot(m.wasm), m.offset);
    emitSlotStore(w, groupMemberSlot(m.wasm), m.offset);
  }
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(BASE);
  emitFreeListPush(w, DATA, BASE, CAP, BASE, true); // the old raw data buffer
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(NEWCAP).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(NEWDATA).byte(OP_LOCAL_SET).u32(DATA);
  w.byte(OP_END);

  // data[len] = the members, each at its own offset and width; len += 1.
  w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  for (let k = 0; k < n; k++) {
    const m = layout.members[k]!;
    const slot = groupMemberSlot(m.wasm);
    w.byte(OP_LOCAL_GET).u32(BASE);
    w.byte(OP_LOCAL_GET).u32(k + 1);
    emitSlotStore(w, slot, m.offset);
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_popg<sig>(a: i32) -> <members>` — the last element, member-wise. */
function emitGroupArrayPopBody(layout: GroupArrayLayout, checked = true): Uint8Array {
  const n = layout.members.length;
  // param: 0 = a; locals: 1 = newLen, 2 = base
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(1);
  if (checked) {
    // The old length is still in memory (the store below has not run), so the
    // trap's length operand reads the pre-pop count — the scalar pop's law.
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(2);
  // Member 0 first: the multi-value collect pops the LAST member first, so
  // member 0 must sit at the bottom of the operand frame (the call law).
  for (const m of layout.members) {
    w.byte(OP_LOCAL_GET).u32(2);
    emitSlotLoad(w, groupMemberSlot(m.wasm), m.offset);
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_array_fill_valg<sig>(tag: i32, <members>, n: i32) -> i32` — the
 * `Array.new(n, value)` constructor's group form: the bulk-fill object law
 * (cap = max(len, 4), data = raw_alloc(cap * stride)) with one member-wise
 * store loop over the n slots. The caller traps a negative count at the call
 * site, so n arrives non-negative; len = max(0, n) keeps the guard's law
 * regardless.
 */
function emitGroupArrayFillValBody(layout: GroupArrayLayout): Uint8Array {
  const n = layout.members.length;
  // params: 0 = tag, 1..n = members, n+1 = len; locals: ptr, len, cap, data, i, base
  const LEN = n + 1;
  const PTR = n + 2;
  const LENL = n + 3;
  const CAP = n + 4;
  const DATA = n + 5;
  const I = n + 6;
  const BASE = n + 7;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  // len = n > 0 ? n : 0 (mirrors the scalar fill's clamp)
  w.byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_GET).u32(LEN).byte(OP_I32_CONST).s32(0).byte(OP_I32_GT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(LENL);
  // cap = len < 4 ? 4 : len
  w.byte(OP_I32_CONST).s32(4).byte(OP_LOCAL_GET).u32(LENL).byte(OP_LOCAL_GET).u32(LENL).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(CAP);
  // ptr = rho_alloc(24, tag) — the plain scalar-array tag (group arrays share it)
  w.byte(OP_I32_CONST).s32(24).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(PTR);
  // data = rho_raw_alloc(cap * stride)
  w.byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(DATA);
  // every slot paints member-wise; a zero length paints nothing
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_LOCAL_GET).u32(LENL).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(DATA).byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  for (let k = 0; k < n; k++) {
    const m = layout.members[k]!;
    w.byte(OP_LOCAL_GET).u32(BASE);
    w.byte(OP_LOCAL_GET).u32(k + 1);
    emitSlotStore(w, groupMemberSlot(m.wasm), m.offset);
  }
  w.byte(OP_LOCAL_GET).u32(I).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(I);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  // len / cap / data, then the object.
  w.byte(OP_LOCAL_GET).u32(PTR).byte(OP_LOCAL_GET).u32(LENL).byte(OP_I32_STORE).u32(2).u32(12);
  w.byte(OP_LOCAL_GET).u32(PTR).byte(OP_LOCAL_GET).u32(CAP).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(PTR).byte(OP_LOCAL_GET).u32(DATA).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(PTR);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_getg<sig>(a: i32, i: i32) -> <members>` — one element, member-wise. */
function emitGroupArrayGetBody(layout: GroupArrayLayout, checked: boolean): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  // param: 0 = a, 1 = idx; local: 2 = base
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(2);
  for (const m of layout.members) {
    w.byte(OP_LOCAL_GET).u32(2);
    emitSlotLoad(w, groupMemberSlot(m.wasm), m.offset);
  }
  // The owned-call law: the caller transferred a dup'd receiver reference and
  // the body releases it (the scalar twins do this at the expansion site).
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_array_setg<sig>(a: i32, i: i32, <members>)` — one element write, member-wise. */
function emitGroupArraySetBody(layout: GroupArrayLayout, checked: boolean): Uint8Array {
  const n = layout.members.length;
  // params: 0 = a, 1 = idx, 2..2+n = members; local: 2+n = base
  const BASE = n + 2;
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(layout.stride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(BASE);
  for (let k = 0; k < n; k++) {
    const m = layout.members[k]!;
    w.byte(OP_LOCAL_GET).u32(BASE);
    w.byte(OP_LOCAL_GET).u32(k + 2);
    emitSlotStore(w, groupMemberSlot(m.wasm), m.offset);
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  return w.bytes;
}

/** Valtype bytes the group-family signatures speak (module level: the builder runs per module). */
const GROUP_I32 = ValType.I32;
const GROUP_I64 = ValType.I64;
const GROUP_F32 = ValType.F32;
const GROUP_F64 = ValType.F64;

/**
 * One group-family helper descriptor, built from its name: the parsed suffix
 * IS the layout (the flattened member widths, offsets re-derived by the
 * shared law), so the name the lowering emitted fully determines the
 * signature and the body. The `calls` edges are fixed runtime names only.
 */
function buildGroupArrayHelper(name: string): {
  name: string;
  params: number[];
  results: number[];
  calls: string[];
  body: (indexOf: (name: string) => number) => Uint8Array;
} {
  const parsed = parseGroupArrayHelper(name)!;
  const layout = layoutFromWidths(parsed.widths);
  const memberParams = parsed.widths.map((wasm) => valTypeByte(wasm));
  switch (parsed.kind) {
    case "new":
      return { name, params: [GROUP_I32], results: [GROUP_I32], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitGroupArrayNewBody(layout) };
    case "new_cap":
      return { name, params: [GROUP_I32, GROUP_I32], results: [GROUP_I32], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitGroupArrayNewCapBody(layout) };
    case "fill":
      return {
        name,
        params: [GROUP_I32, ...memberParams, GROUP_I32],
        results: [GROUP_I32],
        calls: ["rho_alloc", "rho_raw_alloc"],
        body: () => emitGroupArrayFillValBody(layout),
      };
    case "push":
      return { name, params: [GROUP_I32, ...memberParams], results: [], calls: ["rho_drop", "rho_raw_alloc"], body: () => emitGroupArrayPushBody(layout) };
    case "pop":
      return { name, params: [GROUP_I32], results: memberParams, calls: ["rho_drop", "__rho_trap"], body: () => emitGroupArrayPopBody(layout) };
    case "get":
      // The trailing heap-flag word stays in the signature: the lowerer
      // passes it at every site (a constant 0 for groups — nothing to dup),
      // and the body ignores it, so the scalar and group call shapes share
      // one spelling.
      return {
        name,
        params: [GROUP_I32, GROUP_I32, GROUP_I32],
        results: memberParams,
        calls: parsed.unchecked ? [] : ["__rho_trap"],
        body: () => emitGroupArrayGetBody(layout, !parsed.unchecked),
      };
    case "set":
      return {
        name,
        params: [GROUP_I32, GROUP_I32, ...memberParams, GROUP_I32],
        results: [],
        calls: parsed.unchecked ? ["rho_drop"] : ["rho_drop", "__rho_trap"],
        body: () => emitGroupArraySetBody(layout, !parsed.unchecked),
      };
  }
}

/** Emit the shared collection-length body (`rho_bytes_len` / `rho_map_len` / `rho_set_len`). */
function emitRhoCollectionLenBody(dropReceiver = true): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(1);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_bytes_new() -> i32`: 24-byte object, cap=8, len=0, data=raw_alloc(8). */
function emitRhoBytesNewBody(): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  w.byte(OP_I32_CONST).s32(24).byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(8).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_CONST).s32(8).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_bytes_new_cap(n: i32) -> i32`: the `Bytes.new(n)` constructor —
 * the plain form's 24-byte object with len 0, but the data buffer sized for
 * the requested capacity. The clamp keeps every downstream invariant the
 * plain form owns: n below the 8-byte starter (including negative counts —
 * the checker only pins i32, not sign) lands on the same cap-8 object the
 * plain form allocates, so the doubled growth and the free-list law
 * ("buffers under 16 bytes are abandoned on growth") hold unchanged, and
 * `push` needs no new guard. Capacity is never observable from rho code —
 * only through the amortized `+=`/push growth, which respects it by
 * construction (the next growth doubles the requested cap).
 */
function emitRhoBytesNewCapBody(): Uint8Array {
  // param: 0 = n; locals: 1 = obj, 2 = cap
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  w.byte(OP_I32_CONST).s32(24).byte(OP_I32_CONST).s32(BYTES_TYPE_TAG);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(1);
  // cap = n < 8 ? 8 : n — an i32-result if (block type 0x7f) leaves the
  // picked value on the stack for the store that follows.
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_I32_CONST).s32(8);
  w.byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(0x7f);
  w.byte(OP_LOCAL_GET).u32(0);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(8);
  w.byte(OP_END);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_bytes_push(b: i32, v: i32)`. */
function emitRhoBytesPushBody(dropReceiver = true): Uint8Array {
  // params: 0 = b, 1 = v; locals: 2 = len, 3 = cap, 4 = data, 5 = newCap, 6 = newData, 7 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32]));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(12).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(16).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_SET).u32(4);


  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(2).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(RT_BULK_COPY_MIN).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6); // dst = newData
  w.byte(OP_LOCAL_GET).u32(4); // src = data
  w.byte(OP_LOCAL_GET).u32(2); // len bytes = len
  w.byte(OP_PREFIX_0FC).u32(SUB_MEMORY_COPY).byte(0x00).byte(0x00); // memory 0 -> memory 0
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(7).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0);
  w.byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_END);
  // The old buffer (cap bytes) goes back to its free list once it reaches the
  // 16-byte minimum class; the 8-byte initial buffer is abandoned.
  w.byte(OP_LOCAL_GET).u32(3);
  w.byte(OP_I32_CONST).s32(16);
  w.byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_SET).u32(7);
  emitFreeListPush(w, 4, 7, 3, 7, true); // the old raw data buffer
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(16);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(4).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(12);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_bytes_get(b: i32, i: i32) -> i32`. */
function emitRhoBytesGetBody(dropReceiver = true, checked = true): Uint8Array {
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_LOCAL_SET).u32(2);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_bytes_set(b: i32, i: i32, v: i32)`: the element write behind the
 * `set` builtin and the `b[i] = v` sugar. The bounds check and the trap law
 * are the get's own (kind-1 record, the caller stages the site offset), the
 * store keeps exactly the value's low eight bits — `i32.store8`, the same
 * law `rho_bytes_push` writes with — and the receiver's release closes the
 * body (the `_b` twins keep it, like every borrowed helper).
 */
function emitRhoBytesSetBody(dropReceiver = true, checked = true): Uint8Array {
  const w = new ByteWriter();
  if (checked) {
    emitBoundsCheck(w, 1, 0, "staged");
  }
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(20).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(2).byte(OP_I32_STORE8).u32(0).u32(0);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

// ---------------------------------------------------------------------------
// Hash-table runtime (Maps and Sets): open addressing with linear probing
// over a per-slot control-byte array, probed through two start-slot fast
// paths and a displaced byte walk.
//
// `rho_hash(data, len)` mixes `len` bytes at `data` eight at a time: one
// 64-bit accumulator per 8-byte little-endian load (wasm linear-memory loads
// are little-endian by spec, so the byte order is engine-independent), one
// xxhash64 round `acc = rotl(acc + chunk * P1, 31) * P2` per chunk, two
// overlapping in-bounds u32 tail rounds (a byte-at-a-time tail only below
// four bytes), and the xxhash64 avalanche finalizer over `acc ^ (len * P3)`
// before the fold to i32. Integer wasm ops are exactly
// defined (no floating point), so every engine answers the same value; the
// slot ORDER that depends on it is deterministic within a toolchain version
// and unspecified across ones (the documented law). The stored control word
// is the cached hash, forced to >= 2 so 0 and 1 stay reserved as the empty
// and tombstone sentinels; its top seven bits also live in the per-slot
// control byte (see HT_CTRLS) the probe reads. Lookups compare
// full keys, never just hashes: string keys via `rho_str_eq_borrow`, others
// by both 32-bit halves.
//
// Calling convention: every key-taking runtime function receives the key as
// two i32 params (lo, hi). Values narrower than 64 bits ride the low half with
// the high half zero; i64 keys are split from their i64 local by the emitter
// (see `IrArgConv`). Wide map values arrive as one wide param — i64 for the
// `8` variants, f64 for the `8f` ones — and live in the value slot at +12.
// ---------------------------------------------------------------------------

// The xxhash64 primes, spelled as their signed i64 readings for s64().
const HT_HASH_P1 = BigInt.asIntN(64, 0x9e3779b185ebca87n);
const HT_HASH_P2 = BigInt.asIntN(64, 0xc2b2ae3d27d4eb4fn);
const HT_HASH_P3 = BigInt.asIntN(64, 0x165667b19e3779f9n);
const HT_HASH_P5 = BigInt.asIntN(64, 0x27d4eb2f165667c5n);
const HT_HASH_AVAL2 = BigInt.asIntN(64, 0xc2b2ae3d27d4eb4fn);
const HT_HASH_AVAL3 = BigInt.asIntN(64, 0x165667b19e3779f9n);

/**
 * One xxhash64 round on the accumulator in local `h`: `h = rotl(h + chunk * P1, 31) * P2`.
 * The chunk (i64) sits on the operand stack when this runs.
 */
function emitHashRound(w: ByteWriter, h: number): void {
  w.byte(OP_I64_CONST).s64(HT_HASH_P1);
  w.byte(OP_I64_MUL);
  w.byte(OP_LOCAL_GET).u32(h);
  w.byte(OP_I64_ADD);
  w.byte(OP_I64_CONST).s64(31n);
  w.byte(OP_I64_ROTL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P2);
  w.byte(OP_I64_MUL);
  w.byte(OP_LOCAL_SET).u32(h);
}

/** Emit `rho_hash(data: i32, len: i32) -> i32`: eight bytes a step, xxhash64-style. */
function emitRhoHashBody(): Uint8Array {
  // params: 0 = data, 1 = len; locals: 2 = h (i64), 3 = i
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I64, ValType.I32]));
  // h = seed ^ (len * P3): the length joins the state up front, so the final
  // fold cannot blur two lengths' tails into the same value.
  w.byte(OP_I64_CONST).s64(BigInt.asIntN(64, 0x9e3779b185ebca87n));
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_CONST).s64(HT_HASH_P3);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_XOR);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(3);
  // 8-byte chunks, little-endian loads at 1-byte alignment (no address
  // pairing assumed): five ops per eight bytes.
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(8).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GT_U).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I64_LOAD).u32(0).u32(0);
  emitHashRound(w, 2);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(8).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  // The tail, two overlapping in-bounds u32 rounds instead of a byte walk:
  // one at the cursor when four bytes remain, then one at `data + len - 4`
  // (both loads lie fully inside the buffer, and the overlap is just more
  // mixing) — every length past three bytes rides the same short critical
  // path. `h = rotl(h ^ (word * P1), 23) * P2 + P3` per round.
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // B_T4
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_SUB).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_U).byte(OP_BR_IF).u32(0);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_LOAD).u32(0).u32(0).byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_CONST).s64(HT_HASH_P1);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_XOR);
  w.byte(OP_I64_CONST).s64(23n);
  w.byte(OP_I64_ROTL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P2);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P3);
  w.byte(OP_I64_ADD);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(4).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END); // B_T4
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // B_TL
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(4).byte(OP_I32_LT_S).byte(OP_BR_IF).u32(0);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(0);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(4).byte(OP_I32_SUB).byte(OP_I32_LOAD).u32(0).u32(0).byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_CONST).s64(HT_HASH_P1);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_XOR);
  w.byte(OP_I64_CONST).s64(23n);
  w.byte(OP_I64_ROTL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P2);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P3);
  w.byte(OP_I64_ADD);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END); // B_TL
  // 1-3 tail bytes (only a length below four reaches here).
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(1).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(2);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_I64_EXTEND_I32_U);
  w.byte(OP_I64_CONST).s64(HT_HASH_P5);
  w.byte(OP_I64_MUL);
  w.byte(OP_I64_XOR);
  w.byte(OP_I64_CONST).s64(11n);
  w.byte(OP_I64_ROTL);
  w.byte(OP_I64_CONST).s64(HT_HASH_P1);
  w.byte(OP_I64_MUL);
  w.byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  // The xxhash64 avalanche over `h ^ len`: three xor-shift/multiply rounds
  // spread the folded lanes across both 32-bit halves, so the slot mask's low
  // bits and the control byte's high seven both read well-mixed state.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I64_EXTEND_I32_U).byte(OP_LOCAL_GET).u32(2).byte(OP_I64_XOR).byte(OP_LOCAL_SET).u32(2);
  for (const [shift, prime] of [[33n, HT_HASH_AVAL2], [29n, HT_HASH_AVAL3], [32n, null]] as const) {
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_LOCAL_GET).u32(2);
    w.byte(OP_I64_CONST).s64(shift);
    w.byte(OP_I64_SHR_U);
    w.byte(OP_I64_XOR);
    if (prime !== null) {
      w.byte(OP_I64_CONST).s64(prime);
      w.byte(OP_I64_MUL);
    }
    w.byte(OP_LOCAL_SET).u32(2);
  }
  // Fold to i32: the two well-mixed halves xor together.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_WRAP_I64);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I64_CONST).s64(32n).byte(OP_I64_SHR_U).byte(OP_I32_WRAP_I64);
  w.byte(OP_I32_XOR);
  w.byte(OP_END);
  return w.bytes;
}

/** Local slots the shared hash-table probe emitter reads and writes. */
interface HtProbeLocals {
  h: number;
  cap: number;
  data: number;
  /** The control-byte array pointer (the object's HT_CTRLS word). */
  ctrls: number;
  idx: number;
  slot: number;
  ctrl: number;
  tomb: number;
  found: number;
  eq: number;
  // The walk's scratch words. The bodies declare one slot per name; the
  // byte-walk probe uses ctrls, mask (the slot's control byte), won,
  // stopFrom and — on insert paths — newCtrl, and leaves the rest unwritten
  // (slots of the group-scan design this walk replaced; kept so the bodies'
  // local layouts stay put).
  /** The walked slot's control byte (empty/tombstone test). */
  mask: number;
  spill: number;
  cand: number;
  /** The walk's stop: the first empty slot's index (-1 until found). */
  won: number;
  /** The key's own slot index (the fast paths' address). */
  stopFrom: number;
  first: number;
  /** Shares newCtrl's slot, see htScratch. */
  word: number;
}

/** Local slots the shared insert path needs beyond the probe. */
interface HtInsertLocals extends HtProbeLocals {
  /** The map/set object pointer local. */
  obj: number;
  used: number;
  newCap: number;
  newData: number;
  /** The grown table's control-byte array. */
  newCtrl: number;
  i: number;
  live: number;
  j: number;
  rslot: number;
  rctrl: number;
  dslot: number;
}

/**
 * The eight extra locals every probing body allocates for the control-byte
 * scan, at consecutive indices from `first`. `word` (the scan's word cursor)
 * and `newCtrl` (the grown table's control-byte array) are ONE slot: the
 * probe completes before the grow step runs in every body, so the cursor is
 * dead exactly when the fresh array's pointer moves in.
 */
function htScratch(first: number): Pick<HtInsertLocals, "ctrls" | "mask" | "spill" | "cand" | "won" | "stopFrom" | "first" | "newCtrl" | "word"> {
  return {
    ctrls: first,
    mask: first + 1,
    spill: first + 2,
    cand: first + 3,
    won: first + 4,
    stopFrom: first + 5,
    first: first + 6,
    newCtrl: first + 7,
    word: first + 7,
  };
}

/**
 * Emit the FNV-1a hash of `key` into local `dst`. The key mode selects what
 * the (lo, hi) pair carries: 1 = a string object (its bytes are inline at
 * +20), 2 = a Bytes object (its data buffer rides a pointer at +20), and 0 =
 * a raw 8-byte staging of (lo, hi). The result is forced to >= 2 so the
 * empty/tombstone sentinels stay free.
 */
function emitComputeKeyHash(w: ByteWriter, keyLo: number, keyHi: number, isStr: number, dst: number): void {
  w.byte(OP_LOCAL_GET).u32(isStr).byte(OP_I32_CONST).s32(1).byte(OP_I32_EQ).byte(OP_IF).byte(BLOCK_VOID);
  // String key: hash(ptr + STR_DATA, *(ptr + STR_LEN)).
  w.byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_CONST).s32(20).byte(OP_I32_ADD);
  w.byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_LOAD).u32(2).u32(12);
  w.byte(OP_CALL).u32(rt(FN_RHO_HASH));
  w.byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(isStr).byte(OP_IF).byte(BLOCK_VOID);
  // Bytes key: the data buffer is indirect — hash(*(ptr + 20), *(ptr + 12)).
  w.byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_LOAD).u32(2).u32(20);
  w.byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_LOAD).u32(2).u32(12);
  w.byte(OP_CALL).u32(rt(FN_RHO_HASH));
  w.byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_ELSE);
  // Raw key: hash the 8 bytes staged at SCRATCH_KEY.
  w.byte(OP_I32_CONST).s32(SCRATCH_KEY).byte(OP_LOCAL_GET).u32(keyLo).byte(OP_I32_STORE).u32(2).u32(0);
  w.byte(OP_I32_CONST).s32(SCRATCH_KEY).byte(OP_LOCAL_GET).u32(keyHi).byte(OP_I32_STORE).u32(2).u32(4);
  w.byte(OP_I32_CONST).s32(SCRATCH_KEY).byte(OP_I32_CONST).s32(8);
  w.byte(OP_CALL).u32(rt(FN_RHO_HASH));
  w.byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_END);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(dst).byte(OP_I32_CONST).s32(2).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(2).byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_END);
}

/**
 * Push 1 when the key held by `a` equals the incoming (kLo, kHi) key. Side `a`
 * is either a slot address (its key lives at +4/+8) or two local indices. The
 * key mode picks the comparison: 1 = string objects compared inline, 2 = Bytes
 * objects compared through their indirect buffers, 0 = the raw (lo, hi) words.
 */
function emitKeyEq64(
  w: ByteWriter,
  a: { slot: number } | { lo: number; hi: number },
  kLo: number,
  kHi: number,
  isStr: number,
): void {
  const pushALo = (): void => {
    if ("slot" in a) {
      w.byte(OP_LOCAL_GET).u32(a.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY);
    } else {
      w.byte(OP_LOCAL_GET).u32(a.lo);
    }
  };
  const pushAHi = (): void => {
    if ("slot" in a) {
      w.byte(OP_LOCAL_GET).u32(a.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY + 4);
    } else {
      w.byte(OP_LOCAL_GET).u32(a.hi);
    }
  };
  w.byte(OP_LOCAL_GET).u32(isStr).byte(OP_I32_CONST).s32(1).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(ValType.I32);
  pushALo();
  w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_CALL).u32(rt(FN_RHO_STR_EQ_BORROW));
  w.byte(OP_ELSE);
  w.byte(OP_LOCAL_GET).u32(isStr).byte(OP_IF).byte(ValType.I32);
  pushALo();
  w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_CALL).u32(rt(FN_RHO_BYTES_EQ_BORROW));
  w.byte(OP_ELSE);
  pushALo();
  w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_I32_EQ);
  pushAHi();
  w.byte(OP_LOCAL_GET).u32(kHi).byte(OP_I32_EQ);
  w.byte(OP_I32_AND);
  w.byte(OP_END);
  w.byte(OP_END);
}

/** Load cap, data, the control-byte array and used from the collection object. */
function emitHtLoadHeader(w: ByteWriter, L: HtInsertLocals): void {
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(L.cap);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_DATA).byte(OP_LOCAL_SET).u32(L.data);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_CTRLS).byte(OP_LOCAL_SET).u32(L.ctrls);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_USED).byte(OP_LOCAL_SET).u32(L.used);
}


/**
 * Linear probe for the (kLo, kHi) key with cached hash `h`. Two start-slot
 * fast paths settle the common probe without walking: the start slot's
 * cached-hash word matching h is a candidate hit (the key check decides; a
 * false word match falls through), and the start slot's empty byte answers
 * a miss — nothing on the probe sequence sits past it — and hands an insert
 * its write slot (no tombstone can precede the sequence's first slot). The
 * displaced walk reads the control-BYTE array one slot a step — the compact
 * array is the walk's only resident, so empty and tombstone tests never
 * touch the slot array; the slot's cached-hash word loads only when the
 * byte says occupied.
 *
 * Afterwards either `found` = 1 and `slot`/`idx` address the matching slot,
 * or `slot`/`idx` address the empty slot where the walk stopped, and `tomb`
 * holds the first tombstone on the sequence (-1 when none) — the contract
 * the insert paths' tombstone-reuse law keeps (idx is the resolved slot's
 * index on every exit path: the remove paths tombstone the control BYTE at
 * `ctrls + idx`). An occupied run is always followed by an empty slot
 * (used <= 0.75 * cap), so the walk terminates.
 *
 * `composite` switches the probe to the structural-key law: the incoming key
 * is a heap object pointer, the slot's key field holds the stored copy's
 * pointer, and the full-key equality dispatches through the eq closure the
 * caller staged — the answer still lands on the operand stack, exactly where
 * emitKeyEq64 leaves it.
 */
function emitHtProbe(
  w: ByteWriter,
  L: HtProbeLocals,
  kLo: number,
  kHi: number,
  isStr: number,
  wideTable: boolean,
  composite?: { eqClo: number; stored: number; fnIdx: number; eqType: () => number },
  trackTomb = false,
): void {
  const slotSize = wideTable ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  // The walk starts at the start slot; the first empty byte per the cyclic
  // sequence is the stop, so an empty byte between the group base and the
  // start slot must never gate it (the displaced probe walks from the key's
  // own slot, not the group).
  w.byte(OP_LOCAL_GET).u32(L.h).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.stopFrom);
  w.byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L.found);
  w.byte(OP_I32_CONST).s32(-1).byte(OP_LOCAL_SET).u32(L.tomb);
  w.byte(OP_I32_CONST).s32(-1).byte(OP_LOCAL_SET).u32(L.won);
  // The start slot settles the common probe without walking, the two laws
  // the old per-slot probe's first iteration carried:
  //  - the start slot holds this exact hash word: the key check decides (a
  //    hit answers before the scan runs; a false byte-word match falls in),
  //  - the start slot is empty: nothing on the probe sequence sits past it,
  //    so this is the whole answer for a miss and the write slot for an
  //    insert (no tombstone can precede the sequence's first slot).
  // Only a displaced key — an occupied start slot that is not the key —
  // pays the walk. B_PROBE wraps everything: the fast paths branch out of
  // it (depths 2 and 1), and the walk's two exits — the found break and the
  // empty stop — land after it unchanged.
  w.byte(OP_BLOCK).byte(BLOCK_VOID); // B_PROBE
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.slot);
  // Fast path 1: the start slot's cached hash word matches.
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL).byte(OP_LOCAL_GET).u32(L.h).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  if (composite !== undefined) {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_LOCAL_SET).u32(composite.stored);
    w.byte(OP_LOCAL_GET).u32(composite.eqClo).byte(OP_I32_LOAD).u32(2).u32(CLOSURE_FN_SLOT_OFFSET).byte(OP_LOCAL_SET).u32(composite.fnIdx);
    w.byte(OP_LOCAL_GET).u32(composite.eqClo).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(composite.stored).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(composite.eqClo);
    w.byte(OP_LOCAL_GET).u32(composite.stored);
    w.byte(OP_LOCAL_GET).u32(kLo);
    w.byte(OP_LOCAL_GET).u32(composite.fnIdx);
    w.byte(OP_CALL_INDIRECT).u32(composite.eqType()).byte(0x00); // table 0
  } else {
    emitKeyEq64(w, { slot: L.slot }, kLo, kHi, isStr);
  }
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(L.found);
  w.byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BR).u32(2); // eq-if < hash-if < B_PROBE
  w.byte(OP_END);
  w.byte(OP_END);
  // Fast path 2: the start slot's control byte is empty.
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_LOCAL_SET).u32(L.won);
  w.byte(OP_LOCAL_GET).u32(L.stopFrom).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BR).u32(1); // empty-if < B_PROBE
  w.byte(OP_END);
  // The displaced probe walks the control-BYTE array one slot a step — the
  // compact array is the walk's only resident (empty and tombstone tests
  // never touch the slot array; the cached-hash word loads only when the
  // byte says the slot may hold the key). The stop is the first empty byte,
  // the tombstone pick the first 0x01 byte before it, exactly the old
  // per-slot walk's laws.
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID); // B_SCAN > L_SCAN
  // byte = ctrls[idx]: 0 = empty (the stop), 1 = tombstone, else occupied.
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_LOCAL_TEE).u32(L.mask).byte(OP_I32_EQZ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Empty: nothing on the probe sequence sits past it — the whole answer.
  w.byte(OP_LOCAL_GET).u32(L.idx).byte(OP_LOCAL_SET).u32(L.won);
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.slot);
  w.byte(OP_BR).u32(2); // empty-if < L_SCAN < B_SCAN
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.slot);
  // Occupied: the cached-hash word filters before any key equality runs.
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL).byte(OP_LOCAL_GET).u32(L.h).byte(OP_I32_EQ);
  w.byte(OP_IF).byte(BLOCK_VOID);
  if (composite !== undefined) {
    // Structural-key equality: the stored key is a heap object pointer (the
    // slot key field's low half) and the synthesized eq dispatches through
    // the closure object the caller staged. The closure ABI hands the env
    // OWNED (the thunk drops it on return), so the env rides one rho_dup;
    // both keys ride owned references too (one rho_dup each — the eq
    // function is a plain function whose parameters die at return, so the
    // table's copy and the caller's copy each keep their own count).
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_LOCAL_SET).u32(composite.stored);
    w.byte(OP_LOCAL_GET).u32(composite.eqClo).byte(OP_I32_LOAD).u32(2).u32(CLOSURE_FN_SLOT_OFFSET).byte(OP_LOCAL_SET).u32(composite.fnIdx);
    w.byte(OP_LOCAL_GET).u32(composite.eqClo).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(composite.stored).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(kLo).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_LOCAL_GET).u32(composite.eqClo);
    w.byte(OP_LOCAL_GET).u32(composite.stored);
    w.byte(OP_LOCAL_GET).u32(kLo);
    w.byte(OP_LOCAL_GET).u32(composite.fnIdx);
    w.byte(OP_CALL_INDIRECT).u32(composite.eqType()).byte(0x00); // table 0
  } else {
    emitKeyEq64(w, { slot: L.slot }, kLo, kHi, isStr);
  }
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(L.found);
  // idx already addresses the walked slot — the remove paths tombstone the
  // control BYTE at ctrls + idx (the old per-slot probe's contract: idx is
  // the resolved slot's index on every exit path).
  w.byte(OP_BR).u32(3); // eq-if < hash-if < L_SCAN < B_SCAN
  w.byte(OP_END);
  w.byte(OP_END);
  // First tombstone on the sequence (insert paths only).
  if (trackTomb) {
    w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
    w.byte(OP_LOCAL_GET).u32(L.mask).byte(OP_I32_CONST).s32(HT_CTRL_TOMB).byte(OP_I32_EQ);
    w.byte(OP_I32_AND);
    w.byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L.idx).byte(OP_LOCAL_SET).u32(L.tomb);
    w.byte(OP_END);
  }
  // Advance one slot along the probe sequence.
  w.byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BR).u32(0); // again L_SCAN
  w.byte(OP_END).byte(OP_END).byte(OP_END); // L_SCAN, B_SCAN, B_PROBE
}

/**
 * The insert path's growth step, for a probe that found no tombstone: when
 * (used + 1) would pass the 0.75 load factor, double the table, rehash every
 * live slot (tombstones are dropped, `used` becomes the live count) and
 * re-probe so `idx` addresses a free slot for `h`. `cap`/`data`/`ctrls`/
 * `used` and the object header are updated in place; the fresh slot array is
 * zero-filled (all empty) and the fresh control-byte array rides beside it.
 * `valueSlot` selects the 24-byte wide slot layout (8-byte value at +16,
 * word or wide load/store by its Wasm type) over the 16-byte word-slot one.
 */
function emitHtGrow(w: ByteWriter, L: HtInsertLocals, valueSlot: SlotWidth): void {
  const vWide = valueSlot.size === 8;
  const slotSize = vWide ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  // if (used + 1) * 4 > cap * 3
  w.byte(OP_LOCAL_GET).u32(L.used).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(4).byte(OP_I32_MUL);
  w.byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(HT_LOAD_FACTOR_NUM).byte(OP_I32_MUL);
  w.byte(OP_I32_GT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);

  // newCap = cap * 2; newData = raw_alloc(newCap * slotSize) — zero-filled;
  // newCtrl = raw_alloc(ctrlBytes(newCap)) — zero-filled, all empty bytes.
  w.byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(2).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(L.newCap);
  w.byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(L.newData);
  // newCtrl = raw_alloc(newCap >= HT_GROUP ? newCap : HT_GROUP)
  w.byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_I32_GE_U).byte(OP_SELECT);
  w.byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_LOCAL_SET).u32(L.newCtrl);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L.live);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(L.i);

  // Rehash: copy each live old slot into its place in the new table.
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.i).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.i).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.rslot);
  w.byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL).byte(OP_LOCAL_SET).u32(L.rctrl);
  // Live slot (ctrl > 1 unsigned; 0 and 1 are the sentinels)?
  w.byte(OP_LOCAL_GET).u32(L.rctrl).byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1).byte(OP_I32_GT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  // Find an empty slot in the new table from the cached hash, walking the
  // fresh control bytes.
  w.byte(OP_LOCAL_GET).u32(L.rctrl).byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.j);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  // Exit at the first EMPTY control byte (0); occupied and tombstone bytes advance.
  w.byte(OP_LOCAL_GET).u32(L.newCtrl).byte(OP_LOCAL_GET).u32(L.j).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L.j).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.j);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L.newData).byte(OP_LOCAL_GET).u32(L.j).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.dslot);
  // Copy the slot: ctrl word, the control byte, the 8-byte key, the value.
  w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rctrl).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.newCtrl).byte(OP_LOCAL_GET).u32(L.j).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.rctrl).byte(OP_I32_CONST).s32(25).byte(OP_I32_SHR_U).byte(OP_I32_CONST).s32(HT_CTRL_OCC).byte(OP_I32_OR).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_KEY);
  w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY + 4).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_KEY + 4);
  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    const st = storeOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rslot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(st.op).u32(st.align).u32(HT_SLOT_VAL);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.dslot).byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_VAL);
  }
  w.byte(OP_LOCAL_GET).u32(L.live).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.live);
  w.byte(OP_END); // end if live slot
  w.byte(OP_LOCAL_GET).u32(L.i).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.i);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);

  // The old slot array and its control-byte array go back to the free list.
  // Both pushes take their head-address scratch through dead locals — the
  // first push would otherwise clobber L.cap (the old cap this second size
  // still reads), the aliasing the allocator-corruption bug came from.
  w.byte(OP_LOCAL_GET).u32(L.cap).byte(OP_LOCAL_SET).u32(L.rslot); // save old cap
  w.byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_LOCAL_SET).u32(L.i);
  emitFreeListPush(w, L.data, L.i, L.j, L.dslot, true);
  // ctrlBytes(oldCap) = oldCap >= HT_GROUP ? oldCap : HT_GROUP
  w.byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_LOCAL_GET).u32(L.rslot).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_I32_GE_U).byte(OP_SELECT).byte(OP_LOCAL_SET).u32(L.i);
  emitFreeListPush(w, L.ctrls, L.i, L.j, L.rctrl, true);

  // Install the new table; tombstones are gone, so used = live.
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_I32_STORE).u32(2).u32(HT_CAP);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.newData).byte(OP_I32_STORE).u32(2).u32(HT_DATA);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.newCtrl).byte(OP_I32_STORE).u32(2).u32(HT_CTRLS);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.live).byte(OP_I32_STORE).u32(2).u32(HT_USED);
  w.byte(OP_LOCAL_GET).u32(L.newCap).byte(OP_LOCAL_SET).u32(L.cap);
  w.byte(OP_LOCAL_GET).u32(L.newData).byte(OP_LOCAL_SET).u32(L.data);
  w.byte(OP_LOCAL_GET).u32(L.newCtrl).byte(OP_LOCAL_SET).u32(L.ctrls);
  w.byte(OP_LOCAL_GET).u32(L.live).byte(OP_LOCAL_SET).u32(L.used);

  // Re-probe: the fresh table has no tombstones, so walk the control bytes
  // from the cached hash to the first empty slot (0), advancing on every
  // occupied or tombstone byte.
  w.byte(OP_LOCAL_GET).u32(L.h).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_LOAD8_U).u32(0).u32(0).byte(OP_I32_EQZ).byte(OP_BR_IF).u32(1);
  w.byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.cap).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_AND).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_BR).u32(0).byte(OP_END).byte(OP_END);

  w.byte(OP_END); // end load-factor check
}

/**
 * Write the new entry: at the first tombstone when one was passed (the slot
 * count `used` is unchanged), else at the empty slot the probe stopped at
 * (`used` + 1). `len` counts live entries and grows either way. The slot's
 * control byte is written beside the control word, mirroring the occupied
 * state (the tombstone byte the slot may have carried is overwritten). A
 * wide `valueSlot` stores the value at its full width (same +12 offset,
 * 24-byte slot stride).
 */
function emitHtWriteEntry(w: ByteWriter, L: HtInsertLocals, kLo: number, kHi: number, val: number | null, valueSlot: SlotWidth): void {
  const vWide = valueSlot.size === 8;
  const valOffset = HT_SLOT_VAL;
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_GE_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_LOCAL_SET).u32(L.idx);
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L.data).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_CONST).s32(vWide ? HT_SLOT_SIZE8 : HT_SLOT_SIZE).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.slot);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(L.h).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_LOCAL_GET).u32(L.h).byte(OP_I32_CONST).s32(25).byte(OP_I32_SHR_U).byte(OP_I32_CONST).s32(HT_CTRL_OCC).byte(OP_I32_OR).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(kLo).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_KEY);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(kHi).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_KEY + 4);
  if (val !== null) {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(val);
    if (vWide) {
      const st = storeOp(valueSlot.wasm);
      w.byte(st.op).u32(st.align).u32(valOffset);
    } else {
      w.byte(OP_I32_STORE).u32(2).u32(valOffset);
    }
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(valOffset);
  }
  // len += 1
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.obj).byte(OP_I32_LOAD).u32(2).u32(HT_LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  // An empty-slot insert occupies one more slot; a tombstone reuse does not.
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.used).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(L.used);
  w.byte(OP_LOCAL_GET).u32(L.obj).byte(OP_LOCAL_GET).u32(L.used).byte(OP_I32_STORE).u32(2).u32(HT_USED);
  w.byte(OP_END);
}

/**
 * Emit the body shared by `rho_map_new(typeTag)`, `rho_map_new8(typeTag)` and
 * `rho_set_new(typeTag)`: a 32-byte object { len, cap, data, used, slotSize }
 * over an 8-slot zero-filled table. `wideTable` allocates the map's initial
 * slots at the 24-byte wide-value size — every later write in that table uses
 * the same stride, so the initial allocation must match or early inserts
 * would run off the slot array.
 */
function emitHashTableNewBody(wideTable: boolean): Uint8Array {
  // param: 0 = typeTag; local: 1 = ptr
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32]));
  const slotSize = wideTable ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(1);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(HT_INIT_CAP).byte(OP_I32_STORE).u32(2).u32(HT_CAP);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(HT_INIT_CAP * slotSize).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(HT_DATA);
  // The control-byte array: one whole group at minimum, zero-filled — free
  // initialization, every byte an empty marker.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(htCtrlBytes(HT_INIT_CAP)).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(HT_CTRLS);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_USED);
  // Record the slot size for every walker: the drop disposal reads it, since
  // the type tag says which of key/value are heap but not the slot width.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_SIZE_FIELD);
  // Fresh table: generation 0.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_MOD);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_END);
  return w.bytes;
}

/**
 * The largest initial table a capacity hint can pre-size: `2^26` slots is the
 * widest table the doubling chain itself could serve before its slot-byte
 * product (cap * 24 for a wide-value map) would leave i32, so a hint above it
 * lands on the same honest OOM the growth chain would hit — never on a
 * wrapped size.
 */
const HT_MAX_HINT_CAP = 1 << 26;

/**
 * Emit the body shared by `rho_map_new_cap(typeTag, n)`,
 * `rho_map_new_cap8(typeTag, n)` and `rho_set_new_cap(typeTag, n)`: the plain
 * form's 32-byte object over a zero-filled table pre-sized to the capacity
 * HINT — not a length: the table rounds the clamped hint up to the next power
 * of two (slot addressing masks `h & (cap - 1)`), starting at the plain form's
 * 8-slot starter, and every later growth doubles exactly as before. Fewer or
 * more entries behave identically to the plain form; only the allocation
 * timing moves.
 */
function emitHashTableNewCapBody(wideTable: boolean): Uint8Array {
  // params: 0 = typeTag, 1 = n; locals: 2 = ptr, 3 = cap
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32]));
  const slotSize = wideTable ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  // cap = n < 8 ? 8 : min(n, HT_MAX_HINT_CAP) — the starter clamp first
  // (negative, zero and small hints take it, exactly the plain form's
  // object), then the product-safety ceiling.
  w.byte(OP_I32_CONST).s32(HT_INIT_CAP).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_I32_CONST).s32(HT_INIT_CAP).byte(OP_I32_GE_S).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_I32_CONST).s32(HT_MAX_HINT_CAP);
  w.byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_ELSE);
  w.byte(OP_I32_CONST).s32(HT_MAX_HINT_CAP).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_END);
  w.byte(OP_END);
  // Round up to the next power of two: cap--; cap |= cap>>1; ... ; cap++.
  // cap starts at 8 (already a power of two, so the round-up is a no-op
  // there) and never leaves i32 below the ceiling.
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_LOCAL_SET).u32(3);
  for (let shift = 1; shift < 32; shift *= 2) {
    w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(shift).byte(OP_I32_SHR_U).byte(OP_I32_OR).byte(OP_LOCAL_SET).u32(3);
  }
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_I32_CONST).s32(HT_OBJ_SIZE).byte(OP_LOCAL_GET).u32(0);
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(2);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_STORE).u32(2).u32(HT_CAP);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_MUL).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(HT_DATA);
  // The control-byte array, zero-filled (all empty): a whole group at the
  // starter 8-slot table, exactly cap slots above it.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_LOCAL_GET).u32(3).byte(OP_I32_CONST).s32(HT_GROUP).byte(OP_I32_GE_U).byte(OP_SELECT).byte(OP_CALL).u32(rt(FN_RHO_RAW_ALLOC)).byte(OP_I32_STORE).u32(2).u32(HT_CTRLS);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_USED);
  // Record the slot size for every walker: the drop disposal reads it, since
  // the type tag says which of key/value are heap but not the slot width.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(slotSize).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_SIZE_FIELD);
  // Fresh table: generation 0.
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(HT_MOD);
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_END);
  return w.bytes;
}

/**
 * Emit the body shared by the snapshot helpers `rho_set_elems`,
 * `rho_map_keys` and `rho_map_values`:
 *
 *   (obj: i32, elemHeap: i32, arrTag: i32) -> i32
 *
 * The result is a fresh array (built with `arrNew`) holding every live entry
 * of the table in slot order — hash-table order, deliberately unspecified —
 * pushed with `arrPush` (absolute function indices: the word-slot pair for
 * 4-byte entries, or the wide pair matching the entry's Wasm type when the
 * entries are 8-byte scalars).
 * Two widths are independent here: `entry` is the Wasm width of the snapshot
 * element (the map key / set element / map value being copied out), while
 * `wideTable` says whether the table being walked uses the 24-byte wide-value
 * slot layout (a map whose value is i64 or f64). Set elements and map keys ride the
 * 8-byte key field of their slot in either layout; a wide map value lives at
 * +16. Heap-typed entries are `rho_dup`'d into the array, so the snapshot
 * holds its own strong references (wide entries are scalars — no dup); the
 * receiver is dropped like in every other hash-table helper — unless
 * `dropReceiver` is false (the `_b` borrowed variants, picked by the RC pass
 * when the caller provably keeps ownership of the receiver). Empty slots
 * (control 0) and tombstones (control 1) hold nothing and are skipped.
 */
function emitHashTableSnapshotBody(pickKey: boolean, entry: SlotWidth, wideTable: boolean, arrNew: number, arrPush: number, dropReceiver = true): Uint8Array {
  // params: 0 = obj, 1 = elemHeap, 2 = arrTag
  // locals: 3 = arr, 4 = cap, 5 = data, 6 = i, 7 = slot, 8 = entry (entry width)
  const w = new ByteWriter();
  w.raw(encodeLocals([ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(entry.wasm)]));
  const slotStride = wideTable ? HT_SLOT_SIZE8 : HT_SLOT_SIZE;
  w.byte(OP_LOCAL_GET).u32(2).byte(OP_CALL).u32(arrNew).byte(OP_LOCAL_SET).u32(3);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_CAP).byte(OP_LOCAL_SET).u32(4);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_DATA).byte(OP_LOCAL_SET).u32(5);
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(6);
  w.byte(OP_BLOCK).byte(BLOCK_VOID).byte(OP_LOOP).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_LOCAL_GET).u32(4).byte(OP_I32_GE_S).byte(OP_BR_IF).u32(1);
  // slot = data + i * slotStride
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_CONST).s32(slotStride).byte(OP_I32_MUL).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(7);
  // Advance the cursor BEFORE any skip branch below: both the empty/tombstone
  // skip and the fall-through rejoin at the loop head, and a skip that
  // bypassed the increment would spin forever on the first empty slot.
  w.byte(OP_LOCAL_GET).u32(6).byte(OP_I32_CONST).s32(1).byte(OP_I32_ADD).byte(OP_LOCAL_SET).u32(6);
  // skip the slot unless its control word marks a live entry (> 1 unsigned)
  w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1);
  w.byte(OP_I32_GT_U);
  w.byte(OP_I32_EQZ);
  w.byte(OP_BR_IF).u32(0);
  // entry = pickKey ? slot.key : slot.val; an 8-byte entry loads the full 8
  // bytes (a set element or map key rides the key field; a wide map value
  // lives at +16 in the wide layout).
  if (entry.size === 8) {
    const ld = loadOp(entry.wasm);
    w.byte(OP_LOCAL_GET).u32(7).byte(ld.op).u32(ld.align).u32(pickKey ? HT_SLOT_KEY : HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(8);
  } else {
    w.byte(OP_LOCAL_GET).u32(7).byte(OP_I32_LOAD).u32(2).u32(pickKey ? HT_SLOT_KEY : HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(8);
  }
  if (entry.size === 4) {
    // heap entry: bump its refcount so the array owns its own strong
    // reference. rho_dup pops one copy and bumps the count; the leftover
    // stack copy goes back into the local so the void if-block ends with an
    // empty stack. (Wide entries only ever carry scalars: no dup needed.)
    w.byte(OP_LOCAL_GET).u32(1).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(8).byte(OP_LOCAL_GET).u32(8).byte(OP_CALL).u32(rt(FN_RHO_DUP)).byte(OP_LOCAL_SET).u32(8);
    w.byte(OP_END);
  }
  // push takes ownership of the entry and of a dup'd array reference
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_LOCAL_GET).u32(3).byte(OP_CALL).u32(rt(FN_RHO_DUP));
  w.byte(OP_LOCAL_GET).u32(8).byte(OP_CALL).u32(arrPush);
  w.byte(OP_BR).u32(0);
  w.byte(OP_END).byte(OP_END);
  // The receiver was handed over: release it (borrowed variants keep it).
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(3).byte(OP_END);
  return w.bytes;
}

/**
 * Emit the body shared by the per-slot walker helpers the no-snapshot `for`
 * loops call — `rho_ht_live`, `rho_ht_key`, `rho_ht_val` and their width
 * twins (see the wideDefs registrations):
 *
 *   (m, i [, heap]) -> entry
 *
 * `pick: "ctrl"` answers 1 when slot `i` holds a live entry (control word
 * > HT_CTRL_LIVE - 1 unsigned) and 0 for an empty slot or a tombstone;
 * `pick: "key"` / `"val"` load the slot's entry. The slot address is
 * `m.data + i * m.slotSize` — the stride comes from the object's own +28
 * word, so one body serves the narrow and the wide-value layout alike (the
 * field offsets are fixed across layouts). A narrow entry loads the key
 * field's low half or the value word; an 8-byte entry loads the full field.
 * A narrow heap entry is `rho_dup`'d before it returns when the `heap`
 * parameter is 1 — the returned pointer is OWNED, exactly what the loop
 * variable's binding consumes; an 8-byte entry is always a scalar. The
 * receiver is dropped (the owned forms) or left with the caller (the `_b`
 * borrowed twins — the RC pass picks them where the receiver provably
 * outlives the call). No bounds check: the loop's cursor is bounded by the
 * cap it read at entry, and the modification-generation check at the top of
 * every iteration keeps the table frozen, so cap/data/slots stay valid.
 */
function emitHtSlotLoad(pick: "ctrl" | "key" | "val", entry: SlotWidth, dropReceiver: boolean): Uint8Array {
  const needsHeapFlag = pick !== "ctrl" && entry.size === 4;
  // params: 0 = m, 1 = i, [2 = heap]; locals: slot, [entry]
  const w = new ByteWriter();
  w.raw(encodeLocals(needsHeapFlag ? [ValType.I32, ValType.I32] : [ValType.I32]));
  const slotL = needsHeapFlag ? 3 : 2;
  // slot = m.data + i * m.slotSize
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_DATA);
  w.byte(OP_LOCAL_GET).u32(1);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_SIZE_FIELD);
  w.byte(OP_I32_MUL);
  w.byte(OP_I32_ADD);
  w.byte(OP_LOCAL_SET).u32(slotL);
  if (pick === "ctrl") {
    w.byte(OP_LOCAL_GET).u32(slotL).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_CTRL);
    w.byte(OP_I32_CONST).s32(HT_CTRL_LIVE - 1);
    w.byte(OP_I32_GT_U);
  } else {
    const ld = loadOp(entry.wasm);
    w.byte(OP_LOCAL_GET).u32(slotL).byte(ld.op).u32(ld.align).u32(pick === "key" ? HT_SLOT_KEY : HT_SLOT_VAL);
    if (needsHeapFlag) {
      // heap = 1: hand the caller its own strong reference (rho_dup), the
      // table keeps its own. The snapshot bodies follow the same dance.
      const entryL = 4;
      w.byte(OP_LOCAL_SET).u32(entryL);
      w.byte(OP_LOCAL_GET).u32(2).byte(OP_IF).byte(BLOCK_VOID);
      w.byte(OP_LOCAL_GET).u32(entryL).byte(OP_LOCAL_GET).u32(entryL).byte(OP_CALL).u32(rt(FN_RHO_DUP)).byte(OP_LOCAL_SET).u32(entryL);
      w.byte(OP_END);
      w.byte(OP_LOCAL_GET).u32(entryL);
    }
  }
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Count one mutation on the table at `objL`: `mod` += 1 — the generation
 * word a `for` loop records at entry and compares against at the top of
 * every iteration (the fail-fast rule behind TRAP_KIND_MAP_MUTATED in
 * ir.ts). Called only on the paths where the table's content actually
 * changed or was overwritten; a no-op add, an absent remove and every read
 * leave the counter alone, so they never trip a running loop.
 */
function emitHtBumpMod(w: ByteWriter, objL: number): void {
  w.byte(OP_LOCAL_GET).u32(objL);
  w.byte(OP_LOCAL_GET).u32(objL);
  w.byte(OP_I32_LOAD).u32(2).u32(HT_MOD);
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_I32_ADD);
  w.byte(OP_I32_STORE).u32(2).u32(HT_MOD);
}

/** Emit `rho_map_set(m, kLo, kHi, v, kStr, kHeap, vHeap)`; `v` rides `valueSlot`'s width. */
function emitRhoMapSetBody(valueSlot: SlotWidth, dropReceiver = true): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=kLo, 2=kHi, 3=v (i32 | i64 | f64), 4=kStr, 5=kHeap, 6=vHeap
  // locals: 7=h, 8=cap, 9=data, 10=idx, 11=slot, 12=ctrl, 13=tomb, 14=found, 15=eq,
  //         16=newCap, 17=newData, 18=i, 19=used, 20=live, 21=j, 22=rslot, 23=rctrl,
  //         24=dslot, then the probe's scratch (htScratch): 25=ctrls, 26=mask,
  //         27=spill, 28=cand, 29=won, 30=stopFrom, 31=first, 32=newCtrl
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(26).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 7, cap: 8, data: 9, idx: 10, slot: 11, ctrl: 12, tomb: 13, found: 14, eq: 15,
    newCap: 16, newData: 17, i: 18, used: 19, live: 20, j: 21, rslot: 22, rctrl: 23, dslot: 24,
    ...htScratch(25),
  };

  emitComputeKeyHash(w, 1, 2, 4, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 4, vWide, undefined, true);

  // Found — the in-place update law: an existing key's entry is OVERWRITTEN,
  // never removed and reinserted. The slot keeps its control word, its key
  // and therefore its position in the table's slot order; only the value
  // word changes. The RC chain is exact: the replaced value dies once and
  // only once (narrow heap values — an 8-byte value is always scalar, so the
  // wide body omits this branch), the incoming key dies (the table keeps the
  // key it already holds, so a Bytes key mutated after insertion stays
  // reachable under its old content), and then the receiver. A value taken
  // out before the update (a loop's pair binding, a get's Some) holds its
  // own reference and outlives the swap untouched.
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // An overwrite is a counted mutation too (the map's content changed — the
  // Java rule's "set inside the loop traps" pins it), so both paths bump.
  emitHtBumpMod(w, 0);
  if (!vWide) {
    w.byte(OP_LOCAL_GET).u32(6).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_CALL).u32(rt(FN_RHO_DROP));
    w.byte(OP_END);
  }
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(3);
  if (vWide) {
    const st = storeOp(valueSlot.wasm);
    w.byte(st.op).u32(st.align).u32(HT_SLOT_VAL);
  } else {
    w.byte(OP_I32_STORE).u32(2).u32(HT_SLOT_VAL);
  }
  w.byte(OP_LOCAL_GET).u32(5).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Not found: grow first if an empty-slot insert would pass the load factor.
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitHtGrow(w, L, valueSlot);
  w.byte(OP_END);

  emitHtWriteEntry(w, L, 1, 2, 3, valueSlot);
  emitHtBumpMod(w, 0);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_get(m, kLo, kHi, kStr, kHeap, vHeap, optTypeId, optSize) ->
 * optPtr`. A wide `valueSlot` loads the value through its Wasm type and lands
 * it in the Option's 8-byte payload slot at +16 (I64/F64_STORE align 3 — the
 * packed layout's 8-aligned first slot); the narrow body stores a word at
 * +12. The Option variant rides the tag word's high half either way: the
 * shell allocates with None packed in, Some rewrites the tag word with the
 * plain type id and stores the payload (see ENUM_VARIANT_SHIFT, types.ts).
 */
function emitRhoMapGetBody(valueSlot: SlotWidth, dropReceiver = true): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=kLo, 2=kHi, 3=kStr, 4=kHeap, 5=vHeap, 6=optTypeId, 7=optSize
  // locals: 8=h, 9=cap, 10=data, 11=idx, 12=slot, 13=ctrl, 14=tomb, 15=found, 16=eq,
  //         17=opt, 18=val (slot width), 19=used, then htScratch: 20..27
  const w = new ByteWriter();
  // Locals 8..19: nine probe words (h..eq), opt, val (slot width), used.
  w.raw(encodeLocals(
    vWide
      ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(valueSlot.wasm), ValType.I32, ...new Array(8).fill(ValType.I32)]
      : [...new Array(12).fill(ValType.I32), ...new Array(8).fill(ValType.I32)],
  ));
  const L: HtInsertLocals = {
    obj: 0, h: 8, cap: 9, data: 10, idx: 11, slot: 12, ctrl: 13, tomb: 14, found: 15, eq: 16,
    used: 19, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(20),
  };

  // The Option is allocated up front under the None packing (variant 1 in
  // the tag word's high half, see ENUM_VARIANT_SHIFT in types.ts).
  w.byte(OP_LOCAL_GET).u32(7);
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_I32_CONST).s32(1 << 16);
  w.byte(OP_I32_ADD); // typeId < 2^16, so add and or agree
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(17);

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, vWide);

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(18);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(18);
    // Heap value: bump its refcount; the table keeps its own. (An 8-byte value
    // is always scalar, so the wide body omits this branch.)
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(18).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_END);
  }
  // Some: tag word = optTypeId (variant 0), payload at +12 (an 8-byte value
  // keeps its 8-aligned slot at +16, exactly what the layout lays out).
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_LOCAL_GET).u32(6).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_LOCAL_GET).u32(18);
  if (vWide) {
    const st = storeOp(valueSlot.wasm);
    w.byte(st.op).u32(st.align).u32(16);
  } else {
    w.byte(OP_I32_STORE).u32(2).u32(12);
  }
  w.byte(OP_END);

  // The key argument was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_get_o(m, kLo, kHi, kStr, kHeap, vHeap) -> (tag, value)` —
 * the INLINE Option flavor (the Option type is an inline enum, see
 * EnumDef.inline in types.ts): the found/not-found answer is the flat tag
 * word (0 = Some, 1 = None, the plain variant indexes) followed by the value
 * itself, pushed as two wasm results the caller collects into the Option
 * group's own consecutive locals. No allocation anywhere — the whole point
 * of the inline lookup. A wide `valueSlot` loads through its Wasm type; the
 * value is always a scalar on this flavor (an inline Option's payload is
 * non-heap), so no dup and no vHeap branch.
 */
function emitRhoMapGetInlineBody(valueSlot: SlotWidth, dropReceiver = true): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=kLo, 2=kHi, 3=kStr, 4=kHeap (no vHeap: an inline payload
  // is a scalar — the lookup never dups it)
  // locals: 5=h, 6=cap, 7=data, 8=idx, 9=slot, 10=ctrl, 11=tomb, 12=found,
  //         13=eq, 14=used, 15=val (the value slot width), 16=tag, then
  //         htScratch: 17..24
  const valLocal = 15;
  const tagLocal = 16;
  const w = new ByteWriter();
  w.raw(encodeLocals(
    vWide
      ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(valueSlot.wasm), ValType.I32, ...new Array(8).fill(ValType.I32)]
      : [...new Array(12).fill(ValType.I32), ...new Array(8).fill(ValType.I32)],
  ));
  const L: HtInsertLocals = {
    obj: 0, h: 5, cap: 6, data: 7, idx: 8, slot: 9, ctrl: 10, tomb: 11, found: 12, eq: 13,
    used: 14, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(17),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, vWide);

  // None first: the tag defaults to 1 (the locals start zeroed, so the value
  // member is already the dead 0 a None never reads); the found branch below
  // overwrites both.
  w.byte(OP_I32_CONST).s32(1).byte(OP_LOCAL_SET).u32(tagLocal);
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // Some: tag 0, the value straight off the slot (a scalar — no dup).
  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(tagLocal);
  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(valLocal);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(valLocal);
  }
  w.byte(OP_END);

  // The key argument was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  // The flat answer: tag word first, then the value (0 on None — the caller
  // never reads a None's payload member).
  w.byte(OP_LOCAL_GET).u32(tagLocal);
  w.byte(OP_LOCAL_GET).u32(valLocal);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_has(m, kLo, kHi, kStr, kHeap) -> i32` (set_has shares it).
 * `wideTable` only picks the slot stride: wide-value maps lay their slots out
 * at 24 bytes, and the probe must walk the same grid the insert path wrote.
 */
function emitRhoMapHasBody(wideTable: boolean, dropReceiver = true): Uint8Array {
  // params: 0=m, 1=kLo, 2=kHi, 3=kStr, 4=kHeap
  // locals: 5=h, 6=cap, 7=data, 8=idx, 9=slot, 10=ctrl, 11=tomb, 12=found, 13=eq,
  //         14=used, then htScratch: 15..22
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(18).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 5, cap: 6, data: 7, idx: 8, slot: 9, ctrl: 10, tomb: 11, found: 12, eq: 13,
    used: 14, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(15),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, wideTable);

  // The key argument was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_map_remove(m, kLo, kHi, kStr, kHeap, vHeap) -> i32` (bool). */
function emitRhoMapRemoveBody(wideTable: boolean, dropReceiver = true): Uint8Array {
  // params: 0=m, 1=kLo, 2=kHi, 3=kStr, 4=kHeap, 5=vHeap
  // locals: 6=h, 7=cap, 8=data, 9=idx, 10=slot, 11=ctrl, 12=tomb, 13=found, 14=eq,
  //         15=used, then htScratch: 16..23
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(18).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 6, cap: 7, data: 8, idx: 9, slot: 10, ctrl: 11, tomb: 12, found: 13, eq: 14,
    used: 15, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(16),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, wideTable);

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // Only a PRESENT key's removal is a counted mutation: removing an absent
  // key changes nothing, so it never trips a running loop.
  emitHtBumpMod(w, 0);
  // Release the entry's heap parts, tombstone the slot (control word and
  // byte), count it out of len. (A wide value is always scalar: the vHeap
  // drop only exists in the narrow body, where the value word sits at +12.)
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (!wideTable) {
    w.byte(OP_LOCAL_GET).u32(5).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_CALL).u32(rt(FN_RHO_DROP));
    w.byte(OP_END);
  }
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(HT_CTRL_TOMB).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_END);
  // The incoming key was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);

  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_set_add(s, eLo, eHi, eStr, eHeap)`. */
function emitRhoSetAddBody(dropReceiver = true): Uint8Array {
  // params: 0=s, 1=eLo, 2=eHi, 3=eStr, 4=eHeap
  // locals: 5=h, 6=cap, 7=data, 8=idx, 9=slot, 10=ctrl, 11=tomb, 12=found, 13=eq,
  //         14=newCap, 15=newData, 16=i, 17=used, 18=live, 19=j, 20=rslot, 21=rctrl,
  //         22=dslot, then htScratch: 23..30
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(26).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 5, cap: 6, data: 7, idx: 8, slot: 9, ctrl: 10, tomb: 11, found: 12, eq: 13,
    newCap: 14, newData: 15, i: 16, used: 17, live: 18, j: 19, rslot: 20, rctrl: 21, dslot: 22,
    ...htScratch(23),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, false, undefined, true);

  // Already present: the incoming element dies, the receiver is consumed.
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_RETURN);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitHtGrow(w, L, WORD_SLOT); // set elements ride the key field: always word slots
  w.byte(OP_END);

  emitHtWriteEntry(w, L, 1, 2, null, WORD_SLOT);
  // Only a NEW element is a counted mutation: adding an element the set
  // already holds changes nothing, so it never trips a running loop.
  emitHtBumpMod(w, 0);
  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_set_has(s, eLo, eHi, eStr, eHeap) -> i32`: identical to map_has. */
function emitRhoSetHasBody(dropReceiver = true): Uint8Array {
  return emitRhoMapHasBody(false, dropReceiver); // set tables always use word slots
}

/** Emit `rho_set_remove(s, eLo, eHi, eStr, eHeap) -> i32` (bool). */
function emitRhoSetRemoveBody(dropReceiver = true): Uint8Array {
  // params: 0=s, 1=eLo, 2=eHi, 3=eStr, 4=eHeap
  // locals: 5=h, 6=cap, 7=data, 8=idx, 9=slot, 10=ctrl, 11=tomb, 12=found, 13=eq,
  //         14=used, then htScratch: 15..22
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(18).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 5, cap: 6, data: 7, idx: 8, slot: 9, ctrl: 10, tomb: 11, found: 12, eq: 13,
    used: 14, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(15),
  };

  emitComputeKeyHash(w, 1, 2, 3, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, 2, 3, false);

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // Only a present element's removal is a counted mutation.
  emitHtBumpMod(w, 0);
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(HT_CTRL_TOMB).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_END);
  // The incoming element was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_END);

  if (dropReceiver) {
    w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  }
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

// ---------------------------------------------------------------------------
// Composite-key hash-table operations (`*_c`, ordinals 62+).
//
// The structural-key law: the compiler stages every operation before it
// reaches the runtime — the key's deep copy (`K.clone`, so a later write
// through the caller's reference cannot corrupt the table), the cached hash
// (`K.hash`, the synthesized member walk) and the eq closure (`K.eq` as a fn
// value over a capture-less reference thunk). The runtime sees a heap object
// pointer in the key field and everything else the scalar twins do: same
// slot layout, same probe discipline (hash first, then the full-key eq —
// here through the closure dispatch emitHtProbe carries), same growth, same
// RC chain. The twins' key modes (raw words, string, Bytes) have no meaning
// here and the key is ALWAYS heap, so the kStr/kHeap params disappear; the
// eq closure is consumed like the receiver.
//
// Param layouts (the twins' layouts minus the dropped key params, the hash
// and eq slots taking their place):
//   set:        0=m 1=k 2=h 3=eq 4=v 5=vHeap
//   get:        0=m 1=k 2=h 3=eq 4=vHeap 5=optTypeId 6=optSize
//   has:        0=m 1=k 2=h 3=eq          (set_has shares the body)
//   remove:     0=m 1=k 2=h 3=eq 4=vHeap  (set_remove: no vHeap)
//   set_add:    0=s 1=e 2=h 3=eq
// The eq dispatch's type — (env, key, key) -> i32, the reference thunk's
// shape — interns at body-build time; the type section serializes after
// every body, so the index is stable.
// ---------------------------------------------------------------------------

/** The (env, key, key) -> i32 closure-dispatch signature one `_c` body calls through. */
function compositeEqCallType(types: TypeTable): number {
  return types.intern([ValType.I32, ValType.I32, ValType.I32], [ValType.I32]);
}

/** Cache the caller's hash param, forcing it past the two slot sentinels. */
function emitCompositeKeyHash(w: ByteWriter, hParam: number, dst: number): void {
  w.byte(OP_LOCAL_GET).u32(hParam).byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dst).byte(OP_I32_CONST).s32(2).byte(OP_I32_LT_U);
  w.byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_I32_CONST).s32(2).byte(OP_LOCAL_SET).u32(dst);
  w.byte(OP_END);
}

/** Drop the eq closure (param `eq`) and the receiver (param 0) — the shared tail. */
function emitCompositeTail(w: ByteWriter, eq: number): void {
  w.byte(OP_LOCAL_GET).u32(eq).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_CALL).u32(rt(FN_RHO_DROP));
}

/** The stored-key/fn-index locals the composite probe needs, per body. */
interface CompositeProbeLocals {
  stored: number;
  fnIdx: number;
}

/** Emit `rho_map_set_c(m, k, h, eq, v, vHeap)`; `v` rides `valueSlot`'s width. */
function emitCompositeMapSetBody(valueSlot: SlotWidth, eqType: () => number): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=k, 2=h, 3=eq, 4=v (i32 | i64 | f64), 5=vHeap
  // locals: 6=h, 7=cap, 8=data, 9=idx, 10=slot, 11=ctrl, 12=tomb, 13=found,
  //         14=stored, 15=fnIdx, 16=newCap, 17=newData, 18=i, 19=used, 20=live,
  //         21=j, 22=rslot, 23=rctrl, 24=dslot, 25=zero, then htScratch: 26..33
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(28).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 6, cap: 7, data: 8, idx: 9, slot: 10, ctrl: 11, tomb: 12, found: 13, eq: -1,
    newCap: 16, newData: 17, i: 18, used: 19, live: 20, j: 21, rslot: 22, rctrl: 23, dslot: 24,
    ...htScratch(26),
  };
  const probeLocals: CompositeProbeLocals = { stored: 14, fnIdx: 15 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, vWide, { eqClo: 3, ...probeLocals, eqType }, true);

  // Found — the in-place update law: the slot keeps its control word, its
  // STORED key (the copy the insert staged — the incoming deep copy dies)
  // and its position; only the value word changes.
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  emitHtBumpMod(w, 0);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_LOCAL_GET).u32(4);
  if (vWide) {
    const st = storeOp(valueSlot.wasm);
    w.byte(st.op).u32(st.align).u32(HT_SLOT_VAL);
  } else {
    w.byte(OP_I32_STORE).u32(2).u32(HT_SLOT_VAL);
  }
  emitCompositeTail(w, 3);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  // Not found: grow first if an empty-slot insert would pass the load factor.
  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitHtGrow(w, L, valueSlot);
  w.byte(OP_END);

  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(25);
  emitHtWriteEntry(w, L, 1, 25, 4, valueSlot);
  emitHtBumpMod(w, 0);
  emitCompositeTail(w, 3);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_map_get_c(m, k, h, eq, vHeap, optTypeId, optSize) -> optPtr`. */
function emitCompositeMapGetBody(valueSlot: SlotWidth, eqType: () => number): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=k, 2=h, 3=eq, 4=vHeap, 5=optTypeId, 6=optSize
  // locals: 7=h, 8=cap, 9=data, 10=idx, 11=slot, 12=ctrl, 13=tomb, 14=found,
  //         15=stored, 16=fnIdx, 17=opt, 18=val (slot width), 19=used, then
  //         htScratch: 20..27
  const w = new ByteWriter();
  w.raw(encodeLocals(
    vWide
      ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(valueSlot.wasm), ValType.I32, ...new Array(8).fill(ValType.I32)]
      : [...new Array(13).fill(ValType.I32), ...new Array(8).fill(ValType.I32)],
  ));
  const L: HtInsertLocals = {
    obj: 0, h: 7, cap: 8, data: 9, idx: 10, slot: 11, ctrl: 12, tomb: 13, found: 14, eq: -1,
    used: 19, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(20),
  };
  const probeLocals: CompositeProbeLocals = { stored: 15, fnIdx: 16 };

  // The Option allocates up front under the None packing (variant 1 in the
  // tag word's high half).
  w.byte(OP_LOCAL_GET).u32(6);
  w.byte(OP_LOCAL_GET).u32(5);
  w.byte(OP_I32_CONST).s32(1 << 16);
  w.byte(OP_I32_ADD); // typeId < 2^16, so add and or agree
  emitAllocSiteArg(w, 0);
  w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC)).byte(OP_LOCAL_SET).u32(17);

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, vWide, { eqClo: 3, ...probeLocals, eqType });

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(18);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(18);
    // Heap value: bump its refcount; the table keeps its own. (An 8-byte
    // value is always scalar, so the wide body omits this branch.)
    w.byte(OP_LOCAL_GET).u32(4).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(18).byte(OP_CALL).u32(rt(FN_RHO_DUP));
    w.byte(OP_END);
  }
  // Some: tag word = optTypeId (variant 0), payload at +12 (an 8-byte value
  // keeps its 8-aligned slot at +16, exactly what the layout lays out).
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_LOCAL_GET).u32(5).byte(OP_I32_STORE).u32(2).u32(TYPE_TAG_OFFSET);
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_LOCAL_GET).u32(18);
  if (vWide) {
    const st = storeOp(valueSlot.wasm);
    w.byte(st.op).u32(st.align).u32(16);
  } else {
    w.byte(OP_I32_STORE).u32(2).u32(12);
  }
  w.byte(OP_END);

  // The key copy was handed over on every path; the closure and the receiver
  // likewise.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_LOCAL_GET).u32(17).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_get_co(m, k, h, eq) -> (tag, value)` — the composite-key
 * lookup's INLINE Option flavor (the result Option type is an inline enum,
 * EnumDef.inline): the found/not-found answer is the flat tag word
 * (0 = Some, 1 = None, the plain variant indexes) followed by the value
 * itself, pushed as two wasm results the caller collects into the Option
 * group's own consecutive locals. No allocation anywhere — the stored key
 * clone was handed over, the eq closure and the receiver drop in the tail.
 * The value is always a scalar on this flavor (an inline Option's payload
 * is non-heap), so no dup and no vHeap parameter.
 */
function emitCompositeMapGetInlineBody(valueSlot: SlotWidth, eqType: () => number): Uint8Array {
  const vWide = valueSlot.size === 8;
  // params: 0=m, 1=k, 2=h, 3=eq
  // locals: 4=h, 5=cap, 6=data, 7=idx, 8=slot, 9=ctrl, 10=tomb, 11=found,
  //         12=stored, 13=fnIdx, 14=val (slot width), 15=used, 16=tag, then
  //         htScratch: 17..24
  const valLocal = 14;
  const tagLocal = 16;
  const w = new ByteWriter();
  w.raw(encodeLocals(
    vWide
      ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, ValType.I32, valTypeByte(valueSlot.wasm), ValType.I32, ValType.I32, ...new Array(8).fill(ValType.I32)]
      : [...new Array(13).fill(ValType.I32), ...new Array(8).fill(ValType.I32)],
  ));
  const L: HtInsertLocals = {
    obj: 0, h: 4, cap: 5, data: 6, idx: 7, slot: 8, ctrl: 9, tomb: 10, found: 11, eq: -1,
    used: 15, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(17),
  };
  const probeLocals: CompositeProbeLocals = { stored: 12, fnIdx: 13 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, vWide, { eqClo: 3, ...probeLocals, eqType });

  if (vWide) {
    const ld = loadOp(valueSlot.wasm);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(ld.op).u32(ld.align).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(valLocal);
  } else {
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_LOCAL_SET).u32(valLocal);
  }
  w.byte(OP_I32_CONST).s32(1);
  w.byte(OP_LOCAL_GET).u32(L.found);
  w.byte(OP_I32_SUB);
  w.byte(OP_LOCAL_SET).u32(tagLocal);
  // The key copy was handed over on every path; the closure and the receiver
  // likewise.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_LOCAL_GET).u32(tagLocal);
  w.byte(OP_LOCAL_GET).u32(valLocal);
  w.byte(OP_END);
  return w.bytes;
}

/** Emit `rho_map_has_c(m, k, h, eq) -> i32` (set_has shares the body). */
function emitCompositeMapHasBody(wideTable: boolean, eqType: () => number): Uint8Array {
  // params: 0=m, 1=k, 2=h, 3=eq
  // locals: 4=h, 5=cap, 6=data, 7=idx, 8=slot, 9=ctrl, 10=tomb, 11=found,
  //         12=stored, 13=fnIdx, 14=used, then htScratch: 15..22
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(19).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 4, cap: 5, data: 6, idx: 7, slot: 8, ctrl: 9, tomb: 10, found: 11, eq: -1,
    used: 14, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(15),
  };
  const probeLocals: CompositeProbeLocals = { stored: 12, fnIdx: 13 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, wideTable, { eqClo: 3, ...probeLocals, eqType });

  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

/**
 * Emit `rho_map_remove_c(m, k, h, eq, vHeap) -> i32` and its set twin
 * `rho_set_remove_c(s, e, h, eq) -> i32`: the probe plus the removal — a
 * present key's slot tombstones, its stored copy and its value release, len
 * counts out, and only that path counts a mutation.
 */
function emitCompositeRemoveBody(wideTable: boolean, eqType: () => number, vHeap: number | null): Uint8Array {
  // params: 0=m, 1=k, 2=h, 3=eq, (4=vHeap for the map form)
  // locals from 4 (set) or 5 (map): h, cap, data, idx, slot, ctrl, tomb,
  // found, stored, fnIdx, used, then htScratch at base + 11..base + 18
  const base = vHeap === null ? 4 : 5;
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(19).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: base, cap: base + 1, data: base + 2, idx: base + 3, slot: base + 4, ctrl: base + 5,
    tomb: base + 6, found: base + 7, eq: -1,
    used: base + 10, newCap: -1, newData: -1, i: -1, live: -1, j: -1, rslot: -1, rctrl: -1, dslot: -1,
    ...htScratch(base + 11),
  };
  const probeLocals: CompositeProbeLocals = { stored: base + 8, fnIdx: base + 9 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, wideTable, { eqClo: 3, ...probeLocals, eqType });

  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  // Only a PRESENT key's removal is a counted mutation: removing an absent
  // key changes nothing, so it never trips a running loop.
  emitHtBumpMod(w, 0);
  // Release the entry's stored key copy (always a heap object) and value.
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_KEY).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  if (vHeap !== null && !wideTable) {
    w.byte(OP_LOCAL_GET).u32(vHeap).byte(OP_IF).byte(BLOCK_VOID);
    w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_LOAD).u32(2).u32(HT_SLOT_VAL).byte(OP_CALL).u32(rt(FN_RHO_DROP));
    w.byte(OP_END);
  }
  w.byte(OP_LOCAL_GET).u32(L.slot).byte(OP_I32_CONST).s32(1).byte(OP_I32_STORE).u32(2).u32(HT_SLOT_CTRL);
  w.byte(OP_LOCAL_GET).u32(L.ctrls).byte(OP_LOCAL_GET).u32(L.idx).byte(OP_I32_ADD).byte(OP_I32_CONST).s32(HT_CTRL_TOMB).byte(OP_I32_STORE8).u32(0).u32(0);
  w.byte(OP_LOCAL_GET).u32(0).byte(OP_LOCAL_GET).u32(0).byte(OP_I32_LOAD).u32(2).u32(HT_LEN).byte(OP_I32_CONST).s32(1).byte(OP_I32_SUB).byte(OP_I32_STORE).u32(2).u32(HT_LEN);
  w.byte(OP_END);
  // The incoming key copy was handed over on every path: always release it.
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_END);
  return w.bytes;
}

/** Emit `rho_set_add_c(s, e, h, eq)` — the insert-only table twin. */
function emitCompositeSetAddBody(eqType: () => number): Uint8Array {
  // params: 0=s, 1=e, 2=h, 3=eq
  // locals: 4=h, 5=cap, 6=data, 7=idx, 8=slot, 9=ctrl, 10=tomb, 11=found,
  //         12=stored, 13=fnIdx, 14=newCap, 15=newData, 16=i, 17=used, 18=live,
  //         19=j, 20=rslot, 21=rctrl, 22=dslot, 23=zero, then htScratch: 24..31
  const w = new ByteWriter();
  w.raw(encodeLocals(new Array(28).fill(ValType.I32)));
  const L: HtInsertLocals = {
    obj: 0, h: 4, cap: 5, data: 6, idx: 7, slot: 8, ctrl: 9, tomb: 10, found: 11, eq: -1,
    newCap: 14, newData: 15, i: 16, used: 17, live: 18, j: 19, rslot: 20, rctrl: 21, dslot: 22,
    ...htScratch(24),
  };
  const probeLocals: CompositeProbeLocals = { stored: 12, fnIdx: 13 };

  emitCompositeKeyHash(w, 2, L.h);
  emitHtLoadHeader(w, L);
  emitHtProbe(w, L, 1, L.h, L.h, false, { eqClo: 3, ...probeLocals, eqType }, true);

  // Already present: the incoming copy dies, the table keeps its own.
  w.byte(OP_LOCAL_GET).u32(L.found).byte(OP_IF).byte(BLOCK_VOID);
  w.byte(OP_LOCAL_GET).u32(1).byte(OP_CALL).u32(rt(FN_RHO_DROP));
  emitCompositeTail(w, 3);
  w.byte(OP_RETURN);
  w.byte(OP_END);

  w.byte(OP_LOCAL_GET).u32(L.tomb).byte(OP_I32_CONST).s32(0).byte(OP_I32_LT_S);
  w.byte(OP_IF).byte(BLOCK_VOID);
  emitHtGrow(w, L, WORD_SLOT); // set elements ride the key field: always word slots
  w.byte(OP_END);

  w.byte(OP_I32_CONST).s32(0).byte(OP_LOCAL_SET).u32(23);
  emitHtWriteEntry(w, L, 1, 23, null, WORD_SLOT);
  // Only a NEW element is a counted mutation: adding an element the set
  // already holds changes nothing, so it never trips a running loop.
  emitHtBumpMod(w, 0);
  emitCompositeTail(w, 3);
  w.byte(OP_END);
  return w.bytes;
}

/**
 * Clamp the i32 sitting on the operand stack into 0..255, using `dst` as
 * scratch storage. Used by the float-to-byte cast after a saturating
 * truncation to i32.
 */
/**
 * The narrow-result reduction (the byte masking law generalized): an
 * unsigned narrow masks its low bits (byte 0xFF, u16 0xFFFF); a signed
 * narrow sign-extends from its width (the shl/shr_s pair). Runs on whatever
 * the operand stack holds, leaving the reduced value there.
 */
function emitNarrowReduction(w: ByteWriter, law: NarrowLaw): void {
  if (!law.signed) {
    w.byte(OP_I32_CONST).s32(law.bits === 8 ? 255 : 65535);
    w.byte(OP_I32_AND);
    return;
  }
  const shift = 32 - law.bits;
  w.byte(OP_I32_CONST).s32(shift);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(shift);
  w.byte(OP_I32_SHR_S);
}

/** The 0..255 row of the general i32 clamp (the byte cast's saturation). */
function clamp0To255(w: ByteWriter, dst: number): void {
  clampI32To(w, dst, 0, 255);
}

/** Clamp the i32 local `dst` into [lo, hi] with two select pairs (the shape
 * the float->integer saturations share — see the convert switch's narrow
 * rows). The value rides in and out of the local. */
function clampI32To(w: ByteWriter, dst: number, lo: number, hi: number): void {
  w.byte(OP_LOCAL_SET).u32(dst);
  // Low clamp: dst = dst < lo ? lo : dst  (select: cond != 0 picks the first value)
  w.byte(OP_I32_CONST).s32(lo);
  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_I32_CONST).s32(lo);
  w.byte(OP_I32_LT_S);
  w.byte(OP_SELECT);
  w.byte(OP_LOCAL_SET).u32(dst);
  // High clamp: dst = dst > hi ? hi : dst
  w.byte(OP_I32_CONST).s32(hi);
  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_LOCAL_GET).u32(dst);
  w.byte(OP_I32_CONST).s32(hi);
  w.byte(OP_I32_GT_S);
  w.byte(OP_SELECT);
  w.byte(OP_LOCAL_SET).u32(dst);
}

/** The narrow reduction helpers the convert switch shares with the binop law. */
function reduce8Signed(w: ByteWriter): void {
  w.byte(OP_I32_CONST).s32(24);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(24);
  w.byte(OP_I32_SHR_S);
}

function reduce16Signed(w: ByteWriter): void {
  w.byte(OP_I32_CONST).s32(16);
  w.byte(OP_I32_SHL);
  w.byte(OP_I32_CONST).s32(16);
  w.byte(OP_I32_SHR_S);
}

function mask8(w: ByteWriter): void {
  w.byte(OP_I32_CONST).s32(255);
  w.byte(OP_I32_AND);
}

function mask16(w: ByteWriter): void {
  w.byte(OP_I32_CONST).s32(65535);
  w.byte(OP_I32_AND);
}

// ---------------------------------------------------------------------------
// Inlined element access.
//
// Every `arr.get(i)` / `arr.set(i, v)` / `a.len()` / `bytes.get(i)` lowered to
// a call into a runtime helper becomes, at emission, an in-place
// bounds-checked load or store: no call per element. The expansion reproduces
// the helper body exactly — same address arithmetic and load width, same
// bounds check (`i32.ge_u` against the length at +12, branching to the cold
// `__rho_trap` path with the site's source offset when it fails), and
// precisely the RC operations of the helper it replaces, in the helper's
// order: the heap-element `rho_dup` of a word-slot get, the
// overwritten-element drop of a word-slot set, and the receiver drop of every
// owned variant. The demand-driven inclusion (`collectCalled`) treats an
// inlined site as calling those helpers directly, so no module carries
// element-access helper bodies at all — the get/set/len runtime defs are
// gone from the runtime tables, and a lowered shape the expander ever failed
// to recognize would fail loudly at emission (`call to '...' has no function
// index`), not silently fall back to a body that no longer exists.
// `planFunc` still decides per call site, and both the inclusion set and the
// emitter read that one decision, so they can never disagree.
//
// The `*_unchecked` twins (`getUnchecked`/`setUnchecked` builtins, and the
// sites the range-analysis elision renamed — see bounds.ts) expand the same
// way minus the check: out-of-range is undefined within the sandbox.
// ---------------------------------------------------------------------------

/** Which slot layout the accessed collection uses (see the slot law above). */
type AccessSlot = "word" | "i64" | "f64" | "byte";

type ElementAccessShape =
  | { kind: "get"; slot: AccessSlot }
  | { kind: "getBytes" }
  | { kind: "set"; slot: AccessSlot }
  | { kind: "setBytes" }
  | { kind: "len" }
  | { kind: "push"; slot: AccessSlot }
  /**
   * A SIMD window load/store (std/simd): one v128 moved between locals and
   * linear memory over a bounds-checked window. `over: "array"` indexes
   * ELEMENTS of an Array[f32]/Array[i32] (address = data + idx*4, memarg
   * align 4); `over: "bytes"` indexes BYTES of a Bytes object (address =
   * data + idx, memarg align 1). The window width in LENGTH units (4 array
   * elements, 16 bytes) drives the bounds check and the range analysis.
   */
  | { kind: "loadV"; lanes: "f32x4" | "i32x4"; over: "array" | "bytes" }
  | { kind: "storeV"; lanes: "f32x4" | "i32x4"; over: "array" | "bytes" };

/** The bounds window of a SIMD access shape, in the length's own units. */
const SIMD_WINDOW_OF: Record<"f32x4" | "i32x4", { array: number; bytes: number }> = {
  f32x4: { array: 4, bytes: 16 },
  i32x4: { array: 4, bytes: 16 },
};

const ELEMENT_ACCESS: ReadonlyMap<string, ElementAccessShape> = new Map(
  ((): [string, ElementAccessShape][] => {
    // (base name, slot) pairs; `_b` borrowed twins share the shape. One body
    // serves every collection's len (the count sits at +12 on each). The
    // `_unchecked` twins of the get/set/bytes-get bases share the shape too —
    // `InlineAccess.checked` separates them at the expansion.
    const entries: [string, ElementAccessShape][] = [];
    for (const [base, slot] of [
      ["rho_array_get", "word"],
      ["rho_array_get8", "i64"],
      ["rho_array_get8f", "f64"],
      ["rho_array_get1", "byte"],
    ] as [string, AccessSlot][]) {
      entries.push([base, { kind: "get", slot }], [`${base}_b`, { kind: "get", slot }]);
      entries.push([`${base}_unchecked`, { kind: "get", slot }], [`${base}_unchecked_b`, { kind: "get", slot }]);
    }
    for (const [base, slot] of [
      ["rho_array_set", "word"],
      ["rho_array_set8", "i64"],
      ["rho_array_set8f", "f64"],
      ["rho_array_set1", "byte"],
    ] as [string, AccessSlot][]) {
      entries.push([base, { kind: "set", slot }], [`${base}_b`, { kind: "set", slot }]);
      entries.push([`${base}_unchecked`, { kind: "set", slot }], [`${base}_unchecked_b`, { kind: "set", slot }]);
    }
    for (const base of ["rho_bytes_get", "rho_bytes_set", "rho_bytes_len", "rho_array_len", "rho_map_len", "rho_set_len"]) {
      const shape: ElementAccessShape = base.endsWith("get")
        ? { kind: "getBytes" }
        : base.endsWith("set")
          ? { kind: "setBytes" }
          : { kind: "len" };
      entries.push([base, shape], [`${base}_b`, shape]);
      if (base.endsWith("get") || base.endsWith("set")) {
        entries.push([`${base}_unchecked`, shape], [`${base}_unchecked_b`, shape]);
      }
    }
    // The SIMD window loads/stores (std/simd): same four-spelling law per
    // helper (checked, borrowed, unchecked, unchecked-borrowed). Array
    // windows index elements of Array[f32]/Array[i32]; the bytes twins index
    // bytes of a Bytes object.
    for (const lanes of ["f32x4", "i32x4"] as const) {
      const simdEntries: [string, ElementAccessShape][] = [
        [`rho_simd_load_${lanes}`, { kind: "loadV", lanes, over: "array" }],
        [`rho_simd_store_${lanes}`, { kind: "storeV", lanes, over: "array" }],
        [`rho_simd_bytes_load_${lanes}`, { kind: "loadV", lanes, over: "bytes" }],
        [`rho_simd_bytes_store_${lanes}`, { kind: "storeV", lanes, over: "bytes" }],
      ];
      for (const [base, shape] of simdEntries) {
        entries.push([base, shape], [`${base}_b`, shape]);
        entries.push([`${base}_unchecked`, shape], [`${base}_unchecked_b`, shape]);
      }
    }
    return entries;
  })(),
);

/**
 * The push fast-path table, deliberately SEPARATE from ELEMENT_ACCESS: the
 * loop hoist and the strength pass claim ELEMENT_ACCESS sites under a
 * "no header-mutating instruction in the loop" proof, and a push mutates the
 * length header by definition — a hoisted length would freeze the very word
 * the push updates. Sites here expand through their own law only (see the
 * "push" case in emitElementAccess): a borrowed receiver, two scalar args,
 * and a fast path that performs the capacity check, the store and the length
 * bump in place; the grow path stays in the callee.
 */
const PUSH_INLINE: ReadonlyMap<string, AccessSlot> = new Map([
  ["rho_array_push_b", "word"],
  ["rho_array_push1_b", "byte"],
  ["rho_array_push8_b", "i64"],
  ["rho_array_push8f_b", "f64"],
]);

/** What one inlined call site needs from the fixed runtime. */
interface InlineAccess {
  shape: ElementAccessShape;
  /** Statically known heap-element flag (0 or 1); undefined when it is not a plain constant. */
  flag: number | undefined;
  /** The expansion bumps an element's reference count (`rho_dup`). */
  dup: boolean;
  /** The expansion drops the receiver (owned) or an overwritten heap element. */
  drop: boolean;
  /**
   * False for the `*_unchecked` helpers: the expansion performs no bounds
   * check (out-of-range access is undefined within the sandbox). True for
   * every checked site, whose expansion carries the compare-and-trap prologue.
   */
  checked: boolean;
  /**
   * Loop-invariant operands (hoist.ts): IR locals holding the receiver's
   * length and data pointer, loaded once before the enclosing loop. When
   * set, the expansion reads them instead of the receiver's header words —
   * the compare and the trap record against the hoisted length, the address
   * arithmetic from the hoisted pointer. Undefined when the enclosing loop
   * did not qualify for the hoist (or the site has no hoistable receiver).
   */
  hoistedLen?: number;
  hoistedPtr?: number;
  /** Static constant-index fold (strength.ts): the index is not part of the
   * address; the pointer word plus the memarg offset is the whole address. */
  addrNoIdx?: true;
  /**
   * Strength-reduced address register (strength.ts): an i32 local holding the
   * site's element address for the whole loop iteration, stepped at the
   * governing induction's step. When set, the expansion's address is this one
   * `local.get`; a checked site still reads the index operand for its bounds
   * check first.
   */
  addrLocal?: number;
}

/** Slot width per access-slot name; getBytes and len read no slot width. */
const SLOT_OF: Record<AccessSlot, SlotWidth> = { word: WORD_SLOT, i64: WIDE_SLOT, f64: F64_SLOT, byte: BYTE_SLOT };

/**
 * Checked access helpers whose bodies can trap without knowing their call
 * site: before a direct (non-inlined) call to one of these, the emitter stages
 * the site's source offset in the g_trap_offset global, which the helper's
 * cold trap path reads to fill the record. The `_b` twins trap the same way.
 * Unchecked names stage nothing (they cannot trap from the check). Element
 * get/set appears nowhere here: those calls expand in place, so a direct
 * runtime call to one cannot reach the emitter.
 */
const TRAP_STAGE_FUNCS: ReadonlySet<string> = new Set(
  ["rho_bytes_get", "rho_bytes_set", "rho_array_pop", "rho_array_pop8", "rho_array_pop8f", "rho_array_pop1"].flatMap((base) => [base, `${base}_b`]),
);

/**
 * Per-function emission plan: the element-access call sites that expand in
 * place, and the local-cleanup pairs — a temporary written once and read once
 * stays on the wasm operand stack instead of round-tripping through a local.
 */
interface FnPlan {
  elementInline: Map<IrInstr, InlineAccess>;
  /** Never-read heap-flag constants of inlined sites: not emitted at all. */
  skipInstr: Set<IrInstr>;
  /**
   * Consumer instruction -> the folded pairs it consumes (at most two per
   * operand position). A pair WITH a producer is the local-cleanup pair fold:
   * the producer skipped its `local.set`, so the value already sits on the
   * operand stack and only the get is skipped. A pair WITHOUT a producer is
   * an accumulator-chain fold (see `skipStore`): the chain's running value
   * sits on the operand stack, so only the get is skipped and nothing is
   * deferred by the pair itself.
   */
  skipGet: Map<IrInstr, { producer?: IrInstr; local: number; second: boolean }[]>;
  /** Producer instructions whose trailing `local.set` is folded away. */
  deferSet: Set<IrInstr>;
  /**
   * Const-at-use: a temporary written once by a `const` and read exactly once
   * by one of this plan's operand sites loses both the `local.set` and the
   * reader's `local.get` — the constant's bytes emit at the reader's operand
   * position instead. A constant carries no dataflow: nothing rides the
   * operand stack across any instruction, so the entry needs no window, no
   * intervening-instruction law, and no pop-order bookkeeping (unlike the
   * stack-carrying `skipGet` pairs, whose laws this map deliberately does not
   * share). Consumer -> one entry per inlined const operand.
   */
  constUse: Map<IrInstr, { local: number; second: boolean; constInstr: Extract<IrInstr, { k: "const" }> }[]>;
  /**
   * Set/setBytes value reposition: the store's VALUE operand (`args[2]`) is
   * the tip of a straight-line single-use value chain (luma's
   * `state * c + c2` -> `state >> 16 & 255` -> byte-cast chain, fir's f32
   * tap chain) whose every member is a write-once, read-once temp produced
   * by a pure one-push op. Every member is skipped at its own position
   * (`skipInstr`) with its result kept off any local (`deferSet`), and the
   * expansion re-emits the chain, head first, at the value operand position
   * AFTER the address push — the store pops [address, value] with the value
   * on top, which is exactly where the chain's tip lands. Links connect
   * through the same ride discipline the pair fold uses (the link's
   * first-read push is suppressed; the previous member's deferred result is
   * the stack item the op pops). This is the non-const sibling of `constUse`
   * at the value operand (the pair fold cannot reach the shape: the store's
   * first-read position is the index, and a call consumer takes no second
   * fold). The walk window is the pair walk's own transparency, widened:
   * whole pure one-push sibling segments (the other channels' LCG chains,
   * whose `local.set`s run — stack-neutral) and unchecked element stores
   * (self-contained expansions the chain passes under) are transparent
   * mids, so a chain may start at the recurrence's producer chain several
   * instructions ahead of its mask. Nothing stays live ACROSS a store: each
   * claimed chain re-emits entirely inside its own store's expansion, so no
   * operand-stack item ever crosses a store boundary (the LIFO discipline
   * cannot be violated by construction).
   * Consumer -> the chain in emission order (head first, tip last; the
   * tip's dst is the store's value local).
   */
  rideValue: Map<IrInstr, IrInstr[]>;
  /**
   * i32->byte `convert` sites whose operand is provably already masked to
   * eight bits (`(x & 255) as byte`): the cast's own mask would be the
   * second `x & 255` in a row, which is the identity, so it is not emitted.
   */
  maskFold: Set<IrInstr>;
  /**
   * `while` instructions whose condition producer folds into the branch: the
   * producer (the last instruction of `condInstrs`, whose dst IS `cond`, with
   * no other reader) skips its trailing `local.set` and the branch's
   * `local.get cond` — the value rides the operand stack into the `i32.eqz`.
   */
  condFold: Set<IrInstr>;
  /**
   * Comparison producers (in `condFold` loops) emitted INVERTED so the branch
   * test drops its `i32.eqz`: `br_if` branches on the negated comparison
   * directly. Integers invert freely; floats only ever invert `eq`/`ne`
   * (`lt` and `ge` disagree on NaN operands, so a float `lt` keeps its eqz).
   */
  invertCmp: Set<IrInstr>;
  /**
   * `storeLocal` instructions of an accumulator chain that are not emitted:
   * the chain `acc = acc + p1; acc = acc + p2` (write-once temps, the acc
   * read back only by the next add of the run) keeps the running value on
   * the operand stack — one `local.get acc` at the run's head, one
   * `local.set acc` at its tail, the intermediate set/get pairs and the
   * suppressed reads gone. Every skipped store's producer is in `deferSet`
   * (its add's result rides), and the next add's acc-side read is suppressed
   * through a producer-less `skipGet` pair, so the stack shape stays exact.
   */
  skipStore: Set<IrInstr>;
  /**
   * i32->i64 `convert` sites emitted as `i64.extend_i32_u`: the source
   * spells the sign-fix idiom `b = x as i64; if x < 0 { b += 2^32 }` — sext
   * plus the conditional 2^32 add IS the zero extension, so the branch (a
   * coin flip on random data: unpredictable, ~15 cycles when missed) and its
   * comparison are not emitted at all. The fold deletes whole instructions,
   * never reorders anything, so every observable value is bit-identical.
   */
  zeroExt: Set<IrInstr>;
}

/** IR instructions that produce a value into `dst` and end with `local.set dst`. */
function producerDst(instr: IrInstr): number | undefined {
  switch (instr.k) {
    case "const":
    case "loadLocal":
    case "binop":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "enumTag":
    case "loadField":
    case "loadPayload":
    case "concatN":
    case "call":
    case "simdSplat":
    case "simdExtractLane":
    case "simdReplaceLane":
      return instr.dst;
    default:
      return undefined;
  }
}

/**
 * The one local a consumer instruction reads first, when folding a deferred
 * producer value into it is order-exact: the deferred value sits at the bottom
 * of the consumer's operand frame, so it must be the consumer's first operand
 * (the wasm op pops it as the left-hand side). `unop` signs: `0 - x` emits its
 * constant first, so a folded operand there would flip the subtraction —
 * i32/i64 negation is excluded. An inlined element-access get/set reads its
 * index argument first (the expansion computes the offset before the data
 * load), so its index folds like a first operand.
 */
function consumerFirstRead(instr: IrInstr, elementInline: Map<IrInstr, InlineAccess>): number | undefined {
  switch (instr.k) {
    case "binop":
      return instr.lhs;
    case "unop":
      return instr.op === "not" || instr.wasm === "f32" || instr.wasm === "f64" ? instr.src : undefined;
    case "simdSplat":
    case "simdExtractLane":
      return instr.src;
    case "simdReplaceLane":
      return instr.src;
    case "call": {
      const inline = elementInline.get(instr);
      if (
        inline !== undefined &&
        (inline.shape.kind === "get" || inline.shape.kind === "set" || inline.shape.kind === "setBytes") &&
        instr.args.length >= 2
      ) {
        return instr.args[1];
      }
      return instr.args.length > 0 ? instr.args[0] : undefined;
    }
    case "storeLocal":
    case "loadLocal":
    case "convert":
    case "reinterpret":
    case "convertInt":
      return instr.src;
    case "declareLocal":
      return instr.init;
    case "return":
      return instr.src;
    default:
      return undefined;
  }
}

/**
 * Binops whose result is bit-identical when the operands swap: exact for the
 * integer ops; for f32/f64 `add`/`mul` the swap can permute NaN payloads,
 * which the wasm spec leaves unspecified anyway. `sub`/`div`/`rem`/shifts and
 * every comparison except `eq`/`ne` are order-sensitive and stay strict.
 */
function isCommutativeBinop(op: IrBinOp): boolean {
  return op === "add" || op === "mul" || op === "and" || op === "or" || op === "xor" || op === "eq" || op === "ne";
}

/**
 * Whether this instruction reads `local` as an operand (the cleanup walk's
 * consumer boundary: an instruction reading the producer's value ends the
 * walk there). Heap-base operands are absent — a temp producer can never
 * name one.
 */
export function instrReadsLocal(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
      return instr.src === local;
    case "simdSplat":
    case "simdExtractLane":
      return instr.src === local;
    case "simdReplaceLane":
      return instr.src === local || instr.value === local;
    case "binop":
      return instr.lhs === local || instr.rhs === local;
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return instr.local === local;
    case "call":
      return instr.args.includes(local);
    case "callIndirect":
      return instr.callee === local || instr.slot === local || instr.args.includes(local);
    case "if":
    case "while":
      return instr.cond === local;
    case "return":
      return instr.src !== undefined && instr.src === local;
    case "declareLocal":
      return instr.init !== undefined && instr.init === local;
    case "concatN":
      return instr.pieces.includes(local);
    case "allocStruct":
      return instr.fields.some((f) => f.src === local);
    case "allocEnum":
      return instr.payloads.some((p) => p.src === local);
    case "enumInit":
      return instr.payloads.some((p) => p.src === local);
    case "allocClosure":
      return instr.captures.some((c) => c.src === local);
    case "allocDyn":
      return instr.payload === local;
    case "groupInit":
      return instr.fields.some((f) => f.src === local);
    case "groupGet":
      return instr.src === local;
    case "groupSet":
      return instr.src === local;
    case "storeField":
      return instr.src === local;
    default:
      return false;
  }
}

/**
 * The locals this instruction reads as operands, in operand order — the
 * enumeration twin of `instrReadsLocal`'s predicate. The plan's reader index
 * is built from this enumeration, so the two must stay in step: a read the
 * enumeration misses but the predicate matches (or the reverse) makes the
 * index claim, or refuse, a reader the scan's own law disagrees with. The
 * deliberate absences mirror the predicate exactly: a `dup`/`dupReg` copy, a
 * `drop`/`dropField` disposal, and a `storeField`'s base (`local`) are not
 * operand reads here.
 */
export function instrReadLocals(instr: IrInstr): number[] {
  switch (instr.k) {
    case "loadLocal":
    case "storeLocal":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "simdSplat":
    case "simdExtractLane":
    case "groupGet":
    case "groupSet":
    case "storeField":
      return [instr.src];
    case "simdReplaceLane":
      return [instr.src, instr.value];
    case "binop":
      return [instr.lhs, instr.rhs];
    case "enumTag":
    case "loadField":
    case "loadPayload":
      return [instr.local];
    case "call":
      return instr.args;
    case "callIndirect":
      return [instr.callee, instr.slot, ...instr.args];
    case "if":
    case "while":
      return [instr.cond];
    case "return":
      return instr.src !== undefined ? [instr.src] : [];
    case "declareLocal":
      return instr.init !== undefined ? [instr.init] : [];
    case "concatN":
      return instr.pieces;
    case "allocStruct":
    case "groupInit":
      return instr.fields.map((f) => f.src);
    case "allocEnum":
    case "enumInit":
      return instr.payloads.map((p) => p.src);
    case "allocClosure":
      return instr.captures.map((c) => c.src);
    case "allocDyn":
      return [instr.payload];
    default:
      return [];
  }
}

/** The float-to-byte casts: their clamp uses `dst` as scratch, no trailing set. */
function isSaturatedByteCast(instr: IrInstr): boolean {
  return (
    instr.k === "convert" &&
    instr.to.kind === "prim" &&
    instr.to.name === "byte" &&
    instr.from.kind === "prim" &&
    (instr.from.name === "f32" || instr.from.name === "f64")
  );
}

/**
 * Compute a function's plan. The read/write/constant scan feeds both halves:
 * the element-access decisions (a constant heap flag picks the expander's
 * dup-free path) and the cleanup pairs (a temporary must be written once and
 * read exactly once, by the very next instruction, to fold).
 */
function planFunc(fn: IrFunc): FnPlan {
  const plan: FnPlan = {
    elementInline: new Map(),
    skipInstr: new Set(),
    skipGet: new Map(),
    deferSet: new Set(),
    constUse: new Map(),
    rideValue: new Map(),
    maskFold: new Set(),
    condFold: new Set(),
    invertCmp: new Set(),
    skipStore: new Set(),
    zeroExt: new Set(),
  };
  const reads = new Map<number, number>();
  // IR local -> wasm slot (the same assignment FuncEmitter makes, value-
  // struct groups included: one slot per member, members consecutive); a
  // pair is only sound when the consumer's emission really runs, which
  // needs every local it touches to have a wasm slot.
  const wasmOf = new Map<number, number>();
  let nextWasm = 0;
  for (const l of fn.locals) {
    if (l.wasm === "none") continue;
    const members = groupTypeMembers(l.type);
    if (members !== undefined) {
      wasmOf.set(l.index, nextWasm);
      nextWasm += members.length;
      continue;
    }
    wasmOf.set(l.index, nextWasm++);
  }
  const writes = new Map<number, number>();
  // Wasm values of i32 `const` temps (fresh, single-write locals); feeds the
  // heap-flag resolution of the element-access decisions.
  const constValues = new Map<number, number>();
  const lists: IrInstr[][] = [];

  const noteRead = (i: number): void => {
    reads.set(i, (reads.get(i) ?? 0) + 1);
  };
  const noteWrite = (i: number, value: number | undefined): void => {
    writes.set(i, (writes.get(i) ?? 0) + 1);
    if (value === undefined) constValues.delete(i);
    else constValues.set(i, value);
  };
  // A value-struct local (an inline group): its multi-slot representation
  // keeps every cleanup fold away from it — the fold machinery pairs ONE
  // set with ONE get, and a group copy is N pairs.
  const isGroup = (i: number): boolean => {
    const l = fn.locals[i];
    return l !== undefined && isGroupType(l.type);
  };
  const note = (instr: IrInstr): void => {
    switch (instr.k) {
      case "const":
        noteWrite(instr.dst, instr.wasm === "i32" && fn.locals[instr.dst]?.isTemp ? Number(instr.value) : undefined);
        break;
      case "loadStaticString":
      case "allocStruct":
      case "allocEnum":
      case "allocClosure":
        noteWrite(instr.dst, undefined);
        break;
      case "loadLocal":
      case "dup":
      case "storeLocal":
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        noteRead(instr.src);
        noteWrite(instr.dst, undefined);
        break;
      case "simdSplat":
      case "simdExtractLane":
        noteRead(instr.src);
        noteWrite(instr.dst, undefined);
        break;
      case "simdReplaceLane":
        noteRead(instr.src);
        noteRead(instr.value);
        noteWrite(instr.dst, undefined);
        break;
      case "groupInit":
        for (const f of instr.fields) noteRead(f.src);
        noteWrite(instr.dst, undefined);
        break;
      case "groupGet":
        noteRead(instr.src);
        noteWrite(instr.dst, undefined);
        break;
      case "groupSet":
        noteRead(instr.src);
        noteWrite(instr.dst, undefined);
        break;
      case "enumInit":
        for (const p of instr.payloads) noteRead(p.src);
        noteWrite(instr.dst, undefined);
        break;
      case "enumTag":
      case "loadField":
      case "loadPayload":
        noteRead(instr.local);
        noteWrite(instr.dst, undefined);
        break;
      case "declareLocal":
        if (instr.init !== undefined) noteRead(instr.init);
        noteWrite(instr.local, undefined);
        break;
      case "binop":
        noteRead(instr.lhs);
        noteRead(instr.rhs);
        noteWrite(instr.dst, undefined);
        break;
      case "storeField":
        noteRead(instr.local);
        noteRead(instr.src);
        break;
      case "dropField":
      case "drop":
        noteRead(instr.local);
        break;
      case "dupReg":
        noteRead(instr.reg);
        break;
      case "call":
        for (const arg of instr.args) noteRead(arg);
        if (instr.dst !== undefined) noteWrite(instr.dst, undefined);
        break;
      case "callIndirect":
        noteRead(instr.callee);
        noteRead(instr.slot);
        for (const arg of instr.args) noteRead(arg);
        break;
      case "if":
      case "while":
        noteRead(instr.cond);
        break;
      case "return":
        if (instr.src !== undefined) noteRead(instr.src);
        break;
      case "concatN":
        for (const piece of instr.pieces) noteRead(piece);
        noteWrite(instr.dst, undefined);
        break;
      case "allocDyn":
        noteRead(instr.payload);
        noteWrite(instr.dst, undefined);
        break;
      default:
        break;
    }
  };

  const work: IrInstr[][] = [fn.body];
  while (work.length > 0) {
    const instrs = work.pop()!;
    lists.push(instrs);
    for (const instr of instrs) {
      note(instr);
      if (instr.k === "if") work.push(instr.then, instr.else);
      else if (instr.k === "while") work.push(instr.condInstrs, instr.body);
      else if (instr.k === "blockScope") work.push(instr.body);
    }
  }

  // Single-write locals -> their producer instruction: the store-through-
  // byte-cast rule walks value chains with it. Only single-write locals map
  // (a multi-write local's "producer" is ambiguous), and entries whose write
  // count later proves different stay absent — the map is read after the
  // full scan, so the counts are final.
  const producerOf = new Map<number, IrInstr>();
  for (const instrs of lists) {
    for (const instr of instrs) {
      const dst = producerDst(instr);
      if (dst === undefined) continue;
      if ((writes.get(dst) ?? 0) === 1) producerOf.set(dst, instr);
      else producerOf.delete(dst);
    }
  }

  // Per-list reader index for the const-at-use scan: local -> the first
  // instruction reading it, in list order (`instrReadsLocal`'s predicate,
  // enumerated by `instrReadLocals`). The scan used to answer "who reads
  // this temp" with a full-list `find` per candidate producer — O(producers
  // x instructions) on a function with many single-use constants (a wide
  // struct literal, a long straight-line body, a big array literal); one
  // shared pass answers every lookup. The scan runs before any list is
  // rewritten (the plan's walks only annotate), so the index cannot go
  // stale inside this function.
  const readerIndexOf = new Map<IrInstr[], Map<number, IrInstr>>();
  for (const instrs of lists) {
    const index = new Map<number, IrInstr>();
    for (const mid of instrs) {
      for (const l of instrReadLocals(mid)) {
        if (!index.has(l)) index.set(l, mid);
      }
    }
    readerIndexOf.set(instrs, index);
  }

  // Element-access decisions. The heap-flag arguments are always fresh
  // constants from the lowerer, so the flag value reads off the const scan;
  // anything else keeps the runtime call. A site the loop hoist annotated
  // carries its hoisted operand locals on the decision unchanged: they only
  // reroute where the expansion reads the header words, never whether it
  // expands.
  const flagOf = (irLocal: number): number | undefined => constValues.get(irLocal);
  const accessOf = (instr: Extract<IrInstr, { k: "call" }>): InlineAccess | undefined => {
    // Push fast-path sites first (their own table and law — see PUSH_INLINE).
    const pushSlot = PUSH_INLINE.get(instr.func);
    if (pushSlot !== undefined) {
      if (instr.borrowRecv !== true) return undefined;
      if (instr.args.length !== 2) return undefined;
      if (instr.resultConv !== undefined) return undefined;
      if (instr.argConv !== undefined) {
        for (let i = 0; i < instr.argConv.length; i++) {
          const conv = instr.argConv[i];
          if (conv === undefined) continue;
          if (i !== 1 || conv !== "f32bits") return undefined;
        }
      }
      // The value is consumed on both paths; a heap value's slot zeroing is
      // the runtime call's job — scalar pushes only (the lab kernels' fills).
      const vTy = fn.locals[instr.args[1]!];
      if (vTy === undefined || vTy.heap || vTy.wasm === "none") return undefined;
      return { shape: { kind: "push", slot: pushSlot }, flag: undefined, dup: false, drop: false, checked: false };
    }
    const shape = ELEMENT_ACCESS.get(instr.func);
    if (shape === undefined) return undefined;
    const checked = !instr.func.includes("_unchecked");
    const clean = (n: number, convAt = -1, allowed: string[] = []): boolean => {
      if (instr.args.length !== n) return false;
      if (instr.resultConv !== undefined && !(shape.kind === "get" && shape.slot === "word" && instr.resultConv === "bitsf32")) {
        return false;
      }
      if (instr.argConv !== undefined) {
        for (let i = 0; i < instr.argConv.length; i++) {
          const conv = instr.argConv[i];
          if (conv === undefined) continue;
          if (i !== convAt || !allowed.includes(conv)) return false;
        }
      }
      return true;
    };
    const owned = instr.borrowRecv !== true;
    switch (shape.kind) {
      case "len":
        // Lengths never fail: no bounds check to elide, so `checked` is false.
        return clean(1) ? { shape, flag: undefined, dup: false, drop: owned, checked: false } : undefined;
      case "getBytes":
        return clean(2) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      case "setBytes":
        return clean(3) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      case "get": {
        if (shape.slot !== "word") {
          return clean(3) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
        }
        if (!clean(3)) return undefined;
        const flag = flagOf(instr.args[2]!);
        if (flag !== 0 && flag !== 1) return undefined;
        // A borrowed-result get (the indexed place's element read) skips the
        // heap element's dup: the slot's reference stays the collection's.
        if (flag === 1 && instr.dst === undefined && instr.borrowResult !== true) return undefined;
        return { shape, flag, dup: flag === 1 && instr.borrowResult !== true, drop: owned, checked };
      }
      case "set": {
        if (shape.slot !== "word") {
          return clean(4) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
        }
        if (!clean(4, 2, ["f32bits"])) return undefined;
        const flag = flagOf(instr.args[3]!);
        if (flag !== 0 && flag !== 1) return undefined;
        return { shape, flag, dup: false, drop: owned || flag === 1, checked };
      }
      // SIMD window sites: scalar windows, no heap flag, no dup/drop of
      // elements; only the receiver's ownership law applies. A load without a
      // result slot is fine (the bounds check is the observable).
      case "loadV":
        return clean(2) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
      case "storeV":
        return clean(3) ? { shape, flag: undefined, dup: false, drop: owned, checked } : undefined;
    }
  };

  for (const instrs of lists) {
    for (const instr of instrs) {
      if (instr.k !== "call") continue;
      const inline = accessOf(instr);
      if (inline !== undefined) {
        if (instr.hoistedLen !== undefined) inline.hoistedLen = instr.hoistedLen;
        if (instr.hoistedPtr !== undefined) inline.hoistedPtr = instr.hoistedPtr;
        if (instr.addrLocal !== undefined) inline.addrLocal = instr.addrLocal;
        if (instr.addrNoIdx !== undefined) inline.addrNoIdx = instr.addrNoIdx;
        plan.elementInline.set(instr, inline);
      }
    }
  }

  // Store-through-byte-cast: a `set1` value argument that is a single-use
  // integer->byte cast temp loses the cast (the argument reads the cast's
  // source directly), and if that source's own producer is the `& 255` mask
  // the cast rode on, the mask goes too. Both elisions are exact because
  // `i32.store8` keeps exactly the value's low eight bits — which is what
  // both the byte masking law and the mask produce. (Float->byte casts are
  // excluded: they saturate, and the saturating result's low byte is not the
  // source's low byte.)
  for (const instrs of lists) {
    for (let ci = 1; ci < instrs.length; ci++) {
      const call = instrs[ci]!;
      if (call.k !== "call" || !call.func.startsWith("rho_array_set1")) continue;
      const inline = plan.elementInline.get(call);
      if (inline === undefined || call.args[2] === undefined) continue;
      const value = call.args[2]!;
      const vLocal = fn.locals[value]!;
      if (vLocal.heap || !vLocal.isTemp || vLocal.wasm !== "i32") continue;
      if ((reads.get(value) ?? 0) !== 1 || (writes.get(value) ?? 0) !== 1) continue;
      const vProd = producerOf.get(value);
      // The cast must be the immediately preceding instruction (its value
      // feeds the store across nothing that could rewrite the source), and
      // it must not be claimed by another rule.
      if (vProd === undefined || instrs[ci - 1] !== vProd) continue;
      if (plan.skipInstr.has(vProd) || plan.deferSet.has(vProd)) continue;
      if (vProd.k !== "convert") continue;
      if (
        vProd.from.kind !== "prim" ||
        (vProd.from.name !== "i32" && vProd.from.name !== "i64") ||
        vProd.to.kind !== "prim" ||
        vProd.to.name !== "byte"
      ) {
        continue;
      }
      if (wasmOf.has(vProd.src) === undefined || wasmOf.has(value) === undefined) continue;
      // A propagated local must actually hold its value at the store: a
      // producer the fold pass deferred has no `local.set` (the value rides
      // the operand stack for that pair's consumer only), and neither side
      // of a claimed producer is readable.
      const holds = (local: number): boolean => {
        const prod = producerOf.get(local);
        return prod === undefined || (!plan.deferSet.has(prod) && !plan.skipInstr.has(prod));
      };
      if (!holds(vProd.src)) continue;
      const srcLocal = fn.locals[vProd.src]!;
      if (srcLocal.heap || fn.locals[vProd.src]!.wasm === "none") continue;
      call.args[2] = vProd.src;
      plan.skipInstr.add(vProd);
      // The mask under the cast: `(x & 255) as byte` — the mask's low byte
      // is the source's low byte, so the store needs neither.
      if (srcLocal.isTemp && !srcLocal.heap && (reads.get(vProd.src) ?? 0) === 1 && (writes.get(vProd.src) ?? 0) === 1) {
        const srcProd = producerOf.get(vProd.src);
        if (
          srcProd !== undefined &&
          srcProd.k === "binop" &&
          srcProd.op === "and" &&
          srcProd.wasm === "i32" &&
          !plan.skipInstr.has(srcProd) &&
          !plan.deferSet.has(srcProd) &&
          constValues.get(srcProd.lhs) === 255 !== (constValues.get(srcProd.rhs) === 255) &&
          wasmOf.has(srcProd.lhs) !== undefined &&
          wasmOf.has(srcProd.rhs) !== undefined
        ) {
          const other = constValues.get(srcProd.lhs) === 255 ? srcProd.rhs : srcProd.lhs;
          const otherLocal = fn.locals[other]!;
          if (!otherLocal.heap && otherLocal.wasm === "i32" && wasmOf.has(other) !== undefined && holds(other)) {
            call.args[2] = other;
            plan.skipInstr.add(srcProd);
          }
        }
      }
    }
  }

  // Redundant byte-mask pairs: `(x & 255) as byte` lowers to two identical
  // `i32.and 255` sequences back to back — the explicit mask, then the cast's
  // own mask (the byte masking law applies where every byte-valued result is
  // produced). When the `& 255` temp feeds exactly one adjacent i32->byte
  // cast, the second mask is the identity and the planner drops it. The value
  // is bit-identical by construction: `and` is pure and (x & 255) & 255 is
  // x & 255.
  for (const instrs of lists) {
    for (let i = 0; i + 1 < instrs.length; i++) {
      const producer = instrs[i]!;
      if (producer.k !== "binop" || producer.op !== "and" || producer.wasm !== "i32") continue;
      const temp = producer.dst;
      const local = fn.locals[temp];
      if (local === undefined || local.heap || !local.isTemp || local.wasm !== "i32") continue;
      if ((reads.get(temp) ?? 0) !== 1) continue;
      if (constValues.get(producer.lhs) !== 255 && constValues.get(producer.rhs) !== 255) continue;
      const consumer = instrs[i + 1]!;
      if (
        consumer.k === "convert" &&
        consumer.src === temp &&
        consumer.from.kind === "prim" &&
        consumer.from.name === "i32" &&
        consumer.to.kind === "prim" &&
        consumer.to.name === "byte"
      ) {
        plan.maskFold.add(consumer);
      }
    }
  }

  // Const-at-use: a temporary written once by a `const` and read exactly once
  // loses both the `local.set` and the reader's `local.get` — the constant's
  // bytes emit at the reader's operand position. This is the stack-free twin
  // of the pair fold below: a constant cannot go stale and nothing rides the
  // operand stack, so the scan needs no window, no intervening-instruction
  // law, and no pop-order mapping — the reader may sit any distance away in
  // its list, and the same folded pairs the reader already consumes keep
  // their frame accounting untouched. Two shapes stay refused: readers whose
  // expansion reads the local's slot ahead of the operand site (plain integer
  // divisions, whose fault checks read both operand slots, and a debug
  // build's overflow-checked `+`/`-`/`*`, whose tests read both operands and
  // the result slot — the same law the pair fold applies — plus inlined
  // element shapes whose index or value must stay addressable), and
  // positions a conversion argument rides (the argument's own conversion
  // would consume the inlined bytes wrongly). The
  // claim also takes the producer out of the pair walk below via `skipInstr`:
  // an instruction that never emits can never defer its set.
  for (const instrs of lists) {
    for (const producer of instrs) {
      if (producer.k !== "const") continue;
      if (plan.skipInstr.has(producer) || plan.deferSet.has(producer)) continue;
      const dst = producer.dst;
      const local = fn.locals[dst];
      // A v128 constant has no scalar bytes to inline (vectors are built by
      // splats and window ops, never by this shape) — leave it to the plain
      // const emission like every other kind.
      if (local === undefined || local.heap || !local.isTemp || local.wasm === "none" || local.wasm === "v128") continue;
      if (isGroup(dst)) continue;
      if ((reads.get(dst) ?? 0) !== 1 || (writes.get(dst) ?? 0) !== 1) continue;
      // The lookup answers the scan's old `find` exactly: a `const` reads no
      // operand, so the producer itself can never be the match, and the
      // index keeps the first reading instruction in list order.
      const reader = readerIndexOf.get(instrs)!.get(dst);
      if (reader === undefined) continue;
      if (plan.skipInstr.has(reader) || plan.deferSet.has(reader)) continue;
      if (isSaturatedByteCast(reader)) continue;
      const inline = plan.elementInline.get(reader);
      if (inline?.checked === true || inline?.shape.kind === "push") continue;
      // Position `second` means the reader's rhs/value operand; every other
      // readable position maps to `first`. `false` below marks a refused
      // shape; the switch falls through to `continue`.
      let second = false;
      let ok = false;
      switch (reader.k) {
        case "binop":
          ok =
            !isGroup(reader.dst) &&
            !isGroup(reader.lhs) &&
            !isGroup(reader.rhs) &&
            wasmOf.has(reader.dst) &&
            wasmOf.has(reader.lhs) &&
            wasmOf.has(reader.rhs);
          if (ok) second = reader.rhs === dst;
          break;
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
        case "simdSplat":
        case "simdExtractLane":
          ok = !isGroup(reader.dst) && !isGroup(reader.src) && wasmOf.has(reader.dst) && wasmOf.has(reader.src);
          break;
        case "simdReplaceLane":
          ok =
            !isGroup(reader.dst) &&
            !isGroup(reader.src) &&
            !isGroup(reader.value) &&
            wasmOf.has(reader.dst) &&
            wasmOf.has(reader.src) &&
            wasmOf.has(reader.value);
          if (ok) second = reader.value === dst;
          break;
        case "loadLocal":
        case "storeLocal":
          ok = !isGroup(reader.dst) && !isGroup(reader.src) && wasmOf.has(reader.dst) && wasmOf.has(reader.src);
          break;
        case "declareLocal":
          ok = reader.init !== undefined && !isGroup(reader.local) && !isGroup(reader.init) && wasmOf.has(reader.local) && wasmOf.has(reader.init);
          break;
        case "return":
          ok = reader.src !== undefined && !isGroup(reader.src) && wasmOf.has(reader.src);
          break;
        case "call": {
          const argAt = reader.args.indexOf(dst);
          if (argAt < 0 || reader.argConv?.[argAt] !== undefined || isGroup(dst) || !wasmOf.has(dst)) break;
          // A checked element site reads its receiver and index through the
          // bounds check first; a push reads its value in two branches —
          // both keep every operand in its slot. A flag-1 (byte) set
          // computes the address twice and would read an unset index slot;
          // a strength-reduced site reads no index operand at all.
          if (inline?.shape.kind === "set" && inline.flag === 1 && argAt === 1) break;
          if (inline?.addrLocal !== undefined && argAt === 1) break;
          ok = true;
          break;
        }
        default:
          ok = false;
      }
      if (!ok) continue;
      if (reader.k === "binop" && (isPlainIntegerDivision(reader) || isOverflowCheckedBinop(reader))) continue;
      let entries = plan.constUse.get(reader);
      if (entries === undefined) {
        entries = [];
        plan.constUse.set(reader, entries);
      }
      entries.push({ local: dst, second, constInstr: producer });
      plan.skipInstr.add(producer);
    }
  }

  // Set/setBytes value reposition: the store's value operand is the tip of a
  // straight-line single-use value chain (luma's `state * c + c2` ->
  // `state >> 16 & 255` -> byte-cast chain, fir's f32 tap chain) whose every
  // member is a write-once, read-once temp produced by a pure one-push op.
  // The whole chain is repositioned INTO the store expansion: each member is
  // skipped at its own position (`skipInstr`) with its result kept off any
  // local (`deferSet`), and the expansion re-emits the chain, head first, at
  // the value operand position AFTER the address push — the store pops
  // [address, value] with the value on top, which is exactly where the
  // chain's tip lands, so no observable op is reordered (the chain still
  // runs entirely before the store; the address arithmetic it now crosses
  // is plain loads of live memory — no stores, no traps). Links connect
  // through the same ride discipline the pair fold uses: the link's
  // first-read push is suppressed (`skipGet`) and the previous member's
  // deferred result is the operand-stack item its op pops. This is the
  // non-const sibling of the const-at-use scan above at the value operand —
  // the pair fold cannot reach the shape (the store's first-read position
  // is the index, and a call consumer takes no second fold). The walk
  // window is the pair walk's transparency, WIDENED (the perf11 lane):
  // between chain members may sit — besides stack-neutral consts and local
  // copies and never-emitting instructions earlier folds skipped — (a) an
  // unclaimed pure one-push op whose own `local.set` still runs
  // (stack-neutral by construction: the sibling channels' LCG chains in the
  // group clones, whose results their OWN stores' chains claim further
  // down), and (b) an unchecked set/setBytes store (its expansion is
  // self-contained: [address, value-chains, store], popping exactly its own
  // operands, never trapping), which the chain passes UNDER. Both keep the
  // LIFO law by construction: a claimed chain re-emits entirely inside its
  // own store's expansion, so no operand-stack item is ever live across a
  // store boundary — the deferred values of channels further down are
  // pushed and popped wholly inside their own expansions. A local copy
  // whose source slot a deferred producer left stale breaks the walk (the
  // copy would propagate garbage), as does any other instruction kind:
  // branches, checked sites, divisions, push sites. Refusals, by law: a
  // checked site keeps the blanket "no folded operands" rule (its bounds
  // check reads the index slot ahead of the pushes — the same shape the
  // pair fold refuses for plain divisions, which stay refused here too:
  // their fault checks read operand slots and would see the chain's un-set
  // ride slot); a flag-1 (heap element) set interleaves the runtime drop
  // call; a float->byte cast saturates through dst scratch and cannot
  // defer; a member with a second reader — luma's LAST channel keeps its
  // set/get round-trip because the loop tail's `state` write-back reads its
  // temp — a claim from an earlier fold, a group/heap/v128 local, or a link
  // whose chain operand is not its first read ends the chain; and the
  // head's own operands must hold their slots — the pair walk below is
  // barred from folding into any never-emitting consumer, so nothing it
  // defers can cross the re-emitted chain.
  for (const instrs of lists) {
    for (let i = 0; i < instrs.length; i++) {
      const head = instrs[i]!;
      if (plan.skipInstr.has(head) || plan.deferSet.has(head)) continue;
      const headDst = producerDst(head);
      if (headDst === undefined) continue;
      const headLocal = fn.locals[headDst];
      if (headLocal === undefined || headLocal.heap || !headLocal.isTemp || headLocal.wasm === "none" || headLocal.wasm === "v128") continue;
      if (isGroup(headDst)) continue;
      if ((reads.get(headDst) ?? 0) !== 1 || (writes.get(headDst) ?? 0) !== 1) continue;
      if (isSaturatedByteCast(head)) continue;
      if (isPlainIntegerDivision(head)) continue;
      // A member's case must run and push exactly its value. Chain links
      // read the previous member through pushOperand (the ride); heads may
      // also open with a field/tag read of a held slot.
      const memberPushes = (instr: IrInstr): boolean => {
        switch (instr.k) {
          case "binop":
            return wasmOf.has(instr.lhs) && wasmOf.has(instr.rhs);
          case "unop":
          case "convert":
          case "reinterpret":
          case "convertInt":
            return wasmOf.has(instr.src);
          case "enumTag":
          case "loadField":
          case "loadPayload":
            return wasmOf.has(instr.local);
          default:
            return false;
        }
      };
      if (!memberPushes(head)) continue;
      // An operand holds when nobody claimed its producer — except an
      // operand the const-at-use scan serves at this member's own operand
      // position (its bytes re-emit there, the slot never matters).
      const holds = (member: IrInstr, local: number): boolean => {
        const prod = producerOf.get(local);
        if (prod === undefined || (!plan.skipInstr.has(prod) && !plan.deferSet.has(prod))) return true;
        const served = plan.constUse.get(member);
        return served !== undefined && served.some((e) => e.local === local);
      };
      const headReads = (instr: IrInstr): number[] => {
        switch (instr.k) {
          case "binop":
            return [instr.lhs, instr.rhs];
          case "unop":
          case "convert":
          case "reinterpret":
          case "convertInt":
            return [instr.src];
          case "enumTag":
          case "loadField":
          case "loadPayload":
            return [instr.local];
          default:
            return [];
        }
      };
      if (!headReads(head).every((l) => holds(head, l))) continue;
      // Walk the chain forward to the consuming store. `tip` is the local
      // the next member (or the store) reads; every member writes it once
      // and is read once.
      const chain: IrInstr[] = [head];
      let tip = headDst;
      let last = i;
      let store: Extract<IrInstr, { k: "call" }> | undefined;
      for (let j = last + 1; j < instrs.length && chain.length < 6; ) {
        // Stack-neutral mids (and never-emitting instructions) are
        // transparent within the walk's window; so are whole pure one-push
        // sibling segments and unchecked element stores (see the scan
        // header — nothing stays live across a store, so the LIFO law
        // holds by construction).
        let next = -1;
        for (; j < instrs.length && j <= last + 32; j++) {
          const mid = instrs[j]!;
          if (mid.k === "const" || mid.k === "loadLocal") {
            if (producerDst(mid) === tip) break;
            if (mid.k === "loadLocal") {
              if (mid.src === tip || mid.dst === tip) break;
              // A copy whose source slot a deferred producer left stale
              // would propagate garbage — the walk stops there.
              const srcProd = producerOf.get(mid.src);
              if (
                srcProd !== undefined &&
                (plan.deferSet.has(srcProd) || plan.skipInstr.has(srcProd)) &&
                !(plan.skipGet.get(mid) ?? []).some((e) => e.local === mid.src) &&
                !(plan.constUse.get(mid) ?? []).some((e) => e.local === mid.src)
              ) {
                break;
              }
            }
            continue;
          }
          if (plan.skipInstr.has(mid)) continue;
          if (instrReadsLocal(mid, tip)) {
            next = j;
            break;
          }
          // An unclaimed pure one-push op whose own `local.set` runs:
          // stack-neutral (pushes one value, the set pops it), so the
          // chain's ride passes under it — the sibling channels' LCG
          // chains in the group clones.
          if (
            !plan.deferSet.has(mid) &&
            !isSaturatedByteCast(mid) &&
            !isPlainIntegerDivision(mid) &&
            memberPushes(mid) &&
            headReads(mid).every((l) => holds(mid, l))
          ) {
            continue;
          }
          // An unchecked set/setBytes store: its expansion is
          // self-contained ([address, value, store] — popping exactly its
          // own operands, never trapping, flag paths closed), so the
          // chain passes under it; the store's own chain, if any, rides
          // wholly inside.
          if (mid.k === "call") {
            const midInline = plan.elementInline.get(mid);
            if (
              midInline !== undefined &&
              (midInline.shape.kind === "set" || midInline.shape.kind === "setBytes") &&
              !midInline.checked &&
              !(midInline.shape.kind === "set" && midInline.flag === 1)
            ) {
              continue;
            }
          }
          break;
        }
        if (next < 0) break;
        const member = instrs[next]!;
        if (member.k !== "call") {
          // A chain link: pure one-push, first-read is exactly the ride
          // position, unclaimed, single-use, its own other operands held.
          const linkDst = producerDst(member);
          if (linkDst === undefined) break;
          const linkLocal = fn.locals[linkDst];
          if (linkLocal === undefined || linkLocal.heap || !linkLocal.isTemp || linkLocal.wasm === "none" || linkLocal.wasm === "v128") break;
          if (isGroup(linkDst)) break;
          if ((reads.get(linkDst) ?? 0) !== 1 || (writes.get(linkDst) ?? 0) !== 1) break;
          if (isSaturatedByteCast(member)) break;
          if (isPlainIntegerDivision(member)) break;
          if (plan.skipInstr.has(member) || plan.deferSet.has(member)) break;
          if (!memberPushes(member)) break;
          if (consumerFirstRead(member, plan.elementInline) !== tip) break;
          const rideReads = headReads(member).filter((l) => l !== tip);
          if (!rideReads.every((l) => holds(member, l))) break;
          chain.push(member);
          tip = linkDst;
          last = next;
          j = next + 1;
          continue;
        }
        // The reader is a call: claim the chain only for a qualifying
        // store whose value operand is the tip.
        const inline = plan.elementInline.get(member);
        if (
          inline !== undefined &&
          !plan.rideValue.has(member) &&
          (inline.shape.kind === "set" || inline.shape.kind === "setBytes") &&
          !inline.checked &&
          !(inline.shape.kind === "set" && inline.flag === 1) &&
          member.args[2] === tip
        ) {
          store = member;
        }
        break;
      }
      if (store === undefined) continue;
      for (let m = 0; m < chain.length; m++) {
        const member = chain[m]!;
        plan.skipInstr.add(member);
        plan.deferSet.add(member);
        if (m > 0) {
          const prevDst = producerDst(chain[m - 1]!)!;
          let pairs = plan.skipGet.get(member);
          if (pairs === undefined) {
            pairs = [];
            plan.skipGet.set(member, pairs);
          }
          pairs.push({ producer: member, local: prevDst, second: false });
        }
      }
      plan.rideValue.set(store, chain);
    }
  }

  // Local-cleanup pairs: a once-written temporary producer, its only reader
  // as the consumer, in one list, with only pure stack-neutral instructions
  // (constants and local copies) in between. The skipped `local.set` leaves
  // the value on the operand stack; every intervening instruction is
  // stack-neutral, so the value still sits in the consumer's operand frame
  // when the consumer runs. A first-operand fold keeps the operand order
  // exact for every op. A second-operand fold is allowed when the consumer
  // binop is commutative: the deferred value pops as the left-hand side, and
  // the swap is bit-identical (for floats it can permute NaN payloads, which
  // the spec leaves unspecified). Several deferred values accumulate in the
  // frame in production order and map onto the consumer's skipped gets by pop
  // order, which is exactly the operand order for a commutative op.
  const deferredLocals = new Set<number>();
  for (const instrs of lists) {
    for (let i = 0; i < instrs.length; i++) {
      const producer = instrs[i]!;
      // A producer already claimed by an earlier chain's walk keeps its one
      // pairing; re-walking it would double-book its slot. An instruction the
      // const-at-use scan removed never emits, so it can never defer either.
      if (plan.deferSet.has(producer) || plan.skipInstr.has(producer)) continue;
      const dst = producerDst(producer);
      if (dst === undefined) continue;
      const local = fn.locals[dst]!;
      if (local.heap || !local.isTemp || local.wasm === "none") continue;
      if (isGroup(dst)) continue; // a group value never rides the operand stack as one unit
      if ((reads.get(dst) ?? 0) !== 1 || (writes.get(dst) ?? 0) !== 1) continue;
      if (isSaturatedByteCast(producer)) continue;
      // The producer's case must run, or nothing lands on the stack for the
      // consumer to read.
      const producerEmits = (): boolean => {
        switch (producer.k) {
          case "loadLocal":
          case "unop":
          case "convert":
          case "reinterpret":
          case "convertInt":
            return wasmOf.has(producer.src);
          case "binop":
            return wasmOf.has(producer.lhs) && wasmOf.has(producer.rhs);
          case "enumTag":
          case "loadField":
          case "loadPayload":
            return wasmOf.has(producer.local);
          case "concatN":
            return producer.pieces.every((p) => wasmOf.has(p));
          default:
            return true;
        }
      };
      if (!producerEmits()) continue;
      // A word-slot get whose dup branch re-reads dst keeps its set.
      const inline = plan.elementInline.get(producer);
      if (inline !== undefined && inline.shape.kind === "get" && inline.dup) continue;
      // A CHAIN LINK: a producing instruction between the primary producer and
      // the consumer that folds into the SAME consumer. Its value pushes onto
      // the frame after the primary's (production order), so the consumer's
      // operand pops see [primary, link1, ...] deepest-first. Only simple
      // single-push producers qualify — no pending folds of their own (their
      // frame position is already accounted here), no shapes whose expansion
      // pushes more than the result.
      const isLink = (mid: IrInstr): boolean => {
        const ldst = producerDst(mid);
        if (ldst === undefined) return false;
        if (plan.deferSet.has(mid) || plan.skipInstr.has(mid)) return false;
        const llocal = fn.locals[ldst];
        if (llocal === undefined || llocal.heap || !llocal.isTemp || llocal.wasm === "none") return false;
        if (isGroup(ldst)) return false;
        if ((reads.get(ldst) ?? 0) !== 1 || (writes.get(ldst) ?? 0) !== 1) return false;
        if (isSaturatedByteCast(mid)) return false;
        if (mid.k === "binop" || mid.k === "unop" || mid.k === "convert" || mid.k === "reinterpret" || mid.k === "convertInt" || mid.k === "enumTag" || mid.k === "loadField" || mid.k === "loadPayload") {
          return true;
        }
        if (mid.k === "call") {
          const linl = plan.elementInline.get(mid);
          if (linl === undefined || linl.shape.kind !== "get" || linl.checked || linl.dup) return false;
          return !plan.skipGet.has(mid);
        }
        return false;
      };
      // Walk forward over pure stack-neutral instructions (and chain links)
      // to the reader.
      const links: IrInstr[] = [];
      let j = i + 1;
      for (; j < instrs.length && j <= i + 3; j++) {
        const mid = instrs[j]!;
        if (mid.k === "const" || mid.k === "loadLocal") {
          if (producerDst(mid) === dst) break;
          if (mid.k === "loadLocal" && (mid.src === dst || deferredLocals.has(mid.src))) break;
          continue;
        }
        // An instruction that READS dst is the natural consumer: stop here
        // (a link must not consume the value it was supposed to carry past).
        if (instrReadsLocal(mid, dst)) break;
        if (links.length === 0 && isLink(mid)) {
          links.push(mid);
          continue;
        }
        break;
      }
      if (j >= instrs.length) continue;
      const consumer = instrs[j]!;
      // A never-emitting consumer (this plan's repositioned value chains,
      // or a cast the store-through rule skipped) takes no folded pair: the
      // suppression would key an instruction that never runs, and the
      // deferred producer would ride under nothing. Re-emitted chains read
      // their non-ride operands from held slots, so nothing may defer them.
      if (plan.skipInstr.has(consumer) || plan.deferSet.has(consumer)) continue;
      // A checked element access reads its index and receiver through the
      // bounds check first, via local.get; a folded operand would sit on the
      // operand stack below the check while its local was never set, so the
      // check (and the address math) would read an unset slot. Checked access
      // sites never take folded operands; unchecked ones fold exactly as
      // before. A push site reads its receiver and value through its own
      // branchy expansion many times — both operands must stay in their
      // slots.
      if (
        plan.elementInline.get(consumer)?.checked === true ||
        plan.elementInline.get(consumer)?.shape.kind === "push"
      ) {
        continue;
      }
      // A strength-reduced unchecked site reads no index operand at all (its
      // address register replaced the arithmetic): a folded index producer's
      // value would sit unconsumed on the operand stack. Its index never folds.
      if (
        consumer.k === "call" &&
        plan.elementInline.get(consumer)?.addrLocal !== undefined &&
        dst === consumer.args[1]
      ) {
        continue;
      }
      // A plain division's fault checks read both operand locals the same
      // way, ahead of the pushes: a folded operand would leave its local
      // unset under the check. Div/rem binops never take folded operands.
      // A debug build's overflow-checked `+`/`-`/`*` reads both operands AND
      // the result slot after the op — the same law; it never takes folded
      // operands either (in release the predicate is constant false, so this
      // changes nothing there).
      if (isPlainIntegerDivision(consumer)) continue;
      if (isOverflowCheckedBinop(consumer)) continue;
      // The consumer's case must run and touch only locals with wasm slots,
      // or the skipped push would leave the value unconsumed.
      const consumerEmits = (foldArg: number): boolean => {
        // A group-typed operand never folds: the consumer's emission for
        // groups is its own N-pair expansion, which consults no skipGet
        // bookkeeping.
        const grp = (i: number): boolean => isGroup(i);
        switch (consumer.k) {
          case "binop":
            return !grp(consumer.dst) && !grp(consumer.lhs) && !grp(consumer.rhs) && wasmOf.has(consumer.dst) && wasmOf.has(consumer.lhs) && wasmOf.has(consumer.rhs);
          case "unop":
          case "storeLocal":
          case "loadLocal":
          case "convert":
          case "reinterpret":
          case "convertInt":
            return !grp(consumer.dst) && !grp(consumer.src) && wasmOf.has(consumer.dst) && wasmOf.has(consumer.src);
          case "declareLocal":
            return !grp(consumer.local) && !grp(consumer.init ?? -1) && wasmOf.has(consumer.local) && wasmOf.has(consumer.init ?? -1);
          case "return":
            return !grp(consumer.src ?? -1) && wasmOf.has(consumer.src ?? -1);
          case "call": {
            if (wasmOf.get(foldArg) === undefined) return false;
            if (grp(foldArg)) return false;
            const inline = plan.elementInline.get(consumer);
            if (inline !== undefined && inline.shape.kind === "set" && inline.flag === 1) {
              // The expansion computes the address twice; the second read
              // needs the local set.
              return false;
            }
            return true;
          }
          default:
            return false;
        }
      };
      const addPair = (second: boolean): void => {
        plan.deferSet.add(producer);
        deferredLocals.add(dst);
        let pairs = plan.skipGet.get(consumer);
        if (pairs === undefined) {
          pairs = [];
          plan.skipGet.set(consumer, pairs);
        }
        pairs.push({ producer, local: dst, second });
      };
      // Chain fold: the primary AND one link both feed this binop. The frame
      // holds [primary, link] deepest-first, so the op pops the link's value
      // in the rhs position and the primary's in the lhs position. Exact when
      // that matches the IR operand order; otherwise a commutative op accepts
      // the swap (bit-identical modulo NaN payload permutation, the same law
      // the single-pair second fold uses). Anything else keeps the plain
      // spelling: the link's own `local.set` empties the frame before the
      // consumer runs, so the primary cannot fold past it alone.
      if (links.length === 1) {
        const link = links[0]!;
        if (
          consumer.k === "binop" &&
          consumerEmits(consumer.lhs) &&
          consumerEmits(consumer.rhs)
        ) {
          const a = dst;
          const b = producerDst(link)!;
          const exact = a === consumer.lhs && b === consumer.rhs;
          const swapped = a === consumer.rhs && b === consumer.lhs;
          if (exact || (swapped && isCommutativeBinop(consumer.op))) {
            plan.deferSet.add(producer);
            plan.deferSet.add(link);
            deferredLocals.add(a);
            deferredLocals.add(b);
            let pairs = plan.skipGet.get(consumer);
            if (pairs === undefined) {
              pairs = [];
              plan.skipGet.set(consumer, pairs);
            }
            // `first` skips the lhs get, `second` the rhs get: in the swapped
            // order the lhs slot holds the rhs value and the op is
            // commutative, so only the slot BOOKKEEPING maps position-exact.
            pairs.push({ producer, local: exact ? a : b, second: false });
            pairs.push({ producer: link, local: exact ? b : a, second: true });
            continue;
          }
        }
        // The chain refused: no fold for the primary here (the link stands
        // between it and the consumer as an emitting instruction).
        continue;
      }
      const first = consumerFirstRead(consumer, plan.elementInline);
      if (first === dst && consumerEmits(consumer.k === "call" ? consumer.args[0]! : dst)) {
        addPair(false);
        continue;
      }
      // Second operand of a commutative binop: the swap is bit-identical.
      if (
        consumer.k === "binop" &&
        isCommutativeBinop(consumer.op) &&
        consumer.rhs === dst &&
        consumerEmits(consumer.rhs)
      ) {
        addPair(true);
      }
    }
  }

  // The heap-flag arguments of inlined sites are constants the expansion
  // never reads: drop the dead `const`/`local.set` pair entirely.
  for (const instrs of lists) {
    for (const instr of instrs) {
      if (instr.k !== "call") continue;
      const inline = plan.elementInline.get(instr);
      if (inline === undefined) continue;
      const flagAt = inline.shape.kind === "get" ? 2 : inline.shape.kind === "set" ? 3 : -1;
      if (flagAt < 0) continue;
      const flagLocal = instr.args[flagAt];
      // The flag temp is fresh per call site, so its only read is the call
      // being replaced.
      if (flagLocal === undefined || (reads.get(flagLocal) ?? 0) !== 1) continue;
      for (const mid of instrs) {
        if (mid.k === "const" && mid.dst === flagLocal) {
          plan.skipInstr.add(mid);
          break;
        }
      }
    }
  }

  // While-condition folds: a `while` whose condition local is produced by the
  // LAST instruction of `condInstrs` (and read nowhere else) loses both the
  // producer's trailing `local.set` and the branch's `local.get` — the value
  // rides the operand stack into the `i32.eqz`. Every loop iteration
  // re-emits `condInstrs`, so the frame shape is identical on the back edge.
  for (const instrs of lists) {
    for (const instr of instrs) {
      if (instr.k !== "while") continue;
      const loop = instr;
      const condInstrs = loop.condInstrs;
      if (condInstrs.length === 0) continue;
      const producer = condInstrs[condInstrs.length - 1]!;
      if (producerDst(producer) !== loop.cond) continue;
      if ((writes.get(loop.cond) ?? 0) !== 1 || (reads.get(loop.cond) ?? 0) !== 1) continue;
      if (isSaturatedByteCast(producer)) continue;
      if (plan.deferSet.has(producer) || plan.skipInstr.has(producer)) continue;
      // A word-slot get whose dup branch re-reads dst keeps its set.
      const inline = plan.elementInline.get(producer);
      if (inline !== undefined && inline.shape.kind === "get" && inline.dup) continue;
      // The producer's case must run and push exactly its value.
      let emits = true;
      switch (producer.k) {
        case "loadLocal":
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
          emits = wasmOf.has(producer.src);
          break;
        case "binop":
          emits = wasmOf.has(producer.lhs) && wasmOf.has(producer.rhs);
          break;
        case "enumTag":
        case "loadField":
        case "loadPayload":
          emits = wasmOf.has(producer.local);
          break;
        case "concatN":
          emits = producer.pieces.every((p) => wasmOf.has(p));
          break;
        default:
          emits = true;
      }
      if (!emits) continue;
      plan.condFold.add(loop);
      plan.deferSet.add(producer);
      // The inverted comparison: `br_if` consumes the negated compare
      // directly and the `i32.eqz` disappears. Only single comparisons
      // invert (an `and`/`or` of conditions does not negate into one
      // instruction), and floats only ever invert equality (see
      // isInvertibleComparison).
      if (
        producer.k === "binop" &&
        producer.mask === undefined &&
        isInvertibleComparison(producer.op, producer.wasm)
      ) {
        plan.invertCmp.add(producer);
      }
    }
  }

  // Sign-fix fold: the source idiom `b = x as i64; if x < 0 { b += 2^32 }`
  // spells the zero extension the long way — sext plus the conditional 2^32
  // add IS `i64.extend_i32_u`. Rewritten, the convert goes branchless and the
  // comparison, its zero constant and the whole `if` are not emitted; on
  // random data the branch flips every iteration, so the mispredictions it
  // cost dominate the loop it sits in. The rewrite deletes instructions and
  // never reorders one, so every value stays bit-identical (zext(x) =
  // sext(x) + (x < 0 ? 2^32 : 0) for every i32).
  for (const instrs of lists) {
    for (let i = 0; i < instrs.length; i++) {
      const conv = instrs[i]!;
      if (
        conv.k !== "convert" ||
        conv.from.kind !== "prim" ||
        conv.from.name !== "i32" ||
        conv.to.kind !== "prim" ||
        conv.to.name !== "i64"
      ) {
        continue;
      }
      // The walk to the comparison: the convert's result may ride through
      // write-once `declareLocal init` copies (the idiom's `let mut b64`
      // binding — written again by the idiom's own store, so the write count
      // is two and the chase is purely positional), with stack-neutral
      // const/copy instrs around it. Anything reading c before the if would
      // see the pre-fold value; anything touching x or c otherwise refuses.
      const x = conv.src;
      let c = conv.dst;
      let k = i + 1;
      for (; k < instrs.length && k <= i + 5; k++) {
        const mid = instrs[k]!;
        if (mid.k === "binop") break;
        if (mid.k === "declareLocal" && mid.init === c) {
          c = mid.local;
          continue;
        }
        if (mid.k !== "const" && mid.k !== "loadLocal") break;
        if (instrReadsLocal(mid, x) || instrReadsLocal(mid, c) || writesLocal(mid, x) || writesLocal(mid, c)) break;
      }
      const lt = instrs[k];
      if (
        lt === undefined ||
        lt.k !== "binop" ||
        lt.op !== "lt" ||
        lt.wasm !== "i32" ||
        lt.lhs !== x ||
        lt.mask !== undefined ||
        (writes.get(lt.rhs) ?? 0) !== 1 ||
        (reads.get(lt.rhs) ?? 0) !== 1
      ) {
        continue;
      }
      const zero = producerOf.get(lt.rhs);
      if (zero === undefined || zero.k !== "const" || zero.wasm !== "i32" || Number(zero.value) !== 0) continue;
      // The if: the comparison's only reader, empty else, and a then-branch
      // of exactly [const 2^32, add <c> + <2^32>, storeLocal c <- sum].
      const br = instrs[k + 1];
      const a0 = br !== undefined && br.k === "if" && br.cond === lt.dst && br.else.length === 0 && br.then.length === 3 ? br.then : undefined;
      if (a0 === undefined) continue;
      const addC = a0[0]!;
      const add = a0[1]!;
      const store = a0[2]!;
      if (
        addC.k !== "const" ||
        addC.wasm !== "i64" ||
        BigInt(addC.value) !== 4294967296n ||
        (writes.get(addC.dst) ?? 0) !== 1 ||
        (reads.get(addC.dst) ?? 0) !== 1 ||
        add.k !== "binop" ||
        add.op !== "add" ||
        add.wasm !== "i64" ||
        (add.lhs !== c && add.rhs !== c) ||
        (add.lhs !== addC.dst && add.rhs !== addC.dst) ||
        store.k !== "storeLocal" ||
        store.dst !== c ||
        store.src !== add.dst
      ) {
        continue;
      }
      plan.zeroExt.add(conv);
      plan.skipInstr.add(zero);
      plan.skipInstr.add(lt);
      plan.skipInstr.add(br!);
    }
  }

  // Whether the write-once producer chain of `local` can reach a read of
  // `acc` (the chain's operand check: a product reading the stale local
  // would compute a different sum). Opaque producers — calls, loads — are
  // span-checked directly or read values fixed before the span.
  const chainReads = (local: number, acc: number, depth: number): boolean => {
    if (local === acc) return true;
    if (depth > 6) return false;
    const prod = (writes.get(local) ?? 0) === 1 ? producerOf.get(local) : undefined;
    if (prod === undefined) return false;
    switch (prod.k) {
      case "loadLocal":
      case "unop":
      case "convert":
      case "reinterpret":
      case "convertInt":
        return chainReads(prod.src, acc, depth + 1);
      case "storeLocal":
        return chainReads(prod.src, acc, depth + 1);
      case "declareLocal":
        return prod.init !== undefined && chainReads(prod.init, acc, depth + 1);
      case "binop":
        return chainReads(prod.lhs, acc, depth + 1) || chainReads(prod.rhs, acc, depth + 1);
      default:
        return false;
    }
  };

  // Accumulator-chain fusion: a run of `acc = acc + p` (the accumulator is a
  // plain multi-write scalar, each sum's temp written once and read only by
  // the next run's add — the unrolled tap-loop shape) keeps the running
  // value on the operand stack. The head's `local.get acc` and the tail's
  // `local.set acc` are today's emission; the intermediate set/get pairs in
  // between are deleted: every skipped store's producer add is already in
  // `deferSet` (its value rides) and the next add's acc-side read is
  // suppressed through a producer-less skipGet pair. The operand-order law:
  // the fused value is the frame's deepest operand, so it pops as the add's
  // lhs — exact for `acc op p` spellings of any op, and for `p op acc` when
  // the op is commutative (the swap law the existing folds use). Between two
  // members nothing may read or write acc — the local is stale while its
  // fresh value rides the stack — and no control flow may open a frame.
  //
  // Two unsound shapes are on record and their laws govern this scan:
  // (a) INTERLEAVED accumulators (`n += 1; sum += c` unrolled) park deferred
  //     stack values on top of each other — the second chain's producer-less
  //     pop would grab the first chain's (or a third chain's) parked value,
  //     because the operand stack is LIFO across chains. The span between a
  //     skipped store and its consumer may therefore only park values
  //     folded into that consumer: every deferred instruction inside the
  //     span must reach the next member through its single-reader chain
  //     (the feeder chain of the member's other operand), and every plain
  //     instruction inside the span must be emission-neutral and consume no
  //     parked value at all.
  // (b) INTER-ACCUMULATOR transfer (`a = a + x; s = s + a`) matches the
  //     next-member shape through the commutative rhs, but its tail store
  //     writes the OTHER accumulator — the head accumulator is never written
  //     back and every later read of it sees a stale value. The run's last
  //     kept store must write the same accumulator the head store writes.
  // Discovery is purely structural; the span laws read the FINAL candidate
  // set (a later step can skip a store inside an earlier step's span), so
  // the validation runs to a fixpoint: a step whose span breaks under the
  // current set is dropped (its store emits again, its producer-less pair
  // is removed) and the remaining steps re-validate. Steps are
  // independently sound — dropping one leaves the others' stack discipline
  // intact (the dropped step's store pops its own producer's ride again).
  type AccStep = { instrs: IrInstr[]; store: IrInstr; bin: IrInstr; nextBin: IrInstr; tail: IrInstr; acc: number; accOnRhs: boolean; storeAt: number; nextAt: number; tailAt: number };
  const accSteps: AccStep[] = [];
  for (const instrs of lists) {
    for (let i = 1; i < instrs.length; i++) {
      const store = instrs[i]!;
      if (store.k !== "storeLocal") continue;
      const acc = store.dst;
      const accTy = fn.locals[acc];
      if (accTy === undefined || accTy.heap || accTy.isTemp || isGroup(acc)) continue;
      const accW = accTy.wasm;
      if (accW !== "i32" && accW !== "i64" && accW !== "f32" && accW !== "f64") continue;
      const bin = instrs[i - 1]!;
      if (bin.k !== "binop" || bin.dst !== store.src || bin.wasm !== accW) continue;
      if (bin.op !== "add" && bin.op !== "sub" && bin.op !== "mul") continue;
      const accOnRhs = bin.rhs === acc && (bin.op === "add" || bin.op === "mul");
      if (bin.lhs !== acc && !accOnRhs) continue;
      // The sum's temp: written once, read once (by this store — whose
      // emission the fold already redirected), so its value can ride.
      if ((reads.get(bin.dst) ?? 0) !== 1 || (writes.get(bin.dst) ?? 0) !== 1) continue;
      if (!plan.deferSet.has(bin)) continue;
      // The next member: another `acc op p` add with a fresh single-read
      // temp, close by, across a span that neither touches acc nor opens a
      // control frame (the deferred product pushes ride the same frame).
      let next = -1;
      for (let j = i + 1; j < instrs.length && j <= i + 32; j++) {
        const mid = instrs[j]!;
        if (
          mid.k === "binop" &&
          mid.wasm === accW &&
          (mid.op === "add" || mid.op === "sub" || mid.op === "mul") &&
          (mid.lhs === acc || (mid.rhs === acc && (mid.op === "add" || mid.op === "mul"))) &&
          (reads.get(mid.dst) ?? 0) === 1 &&
          (writes.get(mid.dst) ?? 0) === 1
        ) {
          next = j;
          break;
        }
        if (!chainSpanNeutral(mid, acc)) break;
      }
      if (next < 0) continue;
      const nextBin = instrs[next]!;
      if (nextBin.k !== "binop" || !plan.deferSet.has(nextBin)) continue;
      // The next member's other operand must not read acc: the local holds
      // the PREVIOUS sum while the fresh one rides the stack.
      const other = nextBin.lhs === acc ? nextBin.rhs : nextBin.lhs;
      if (chainReads(other, acc, 0)) continue;
      // The next member's own store (the fold redirected its get already):
      // the span up to it is acc-clean too, and the store must exist — the
      // chain's tail writes acc back. THE TRANSFER LAW: the tail must write
      // the SAME accumulator (an `a = a + x; s = s + a` step matches the
      // member shape through the commutative rhs but its tail writes `s` —
      // refused here, the head accumulator would go stale).
      let tail = -1;
      for (let k2 = next + 1; k2 < instrs.length && k2 <= next + 4; k2++) {
        const mid = instrs[k2]!;
        if (mid.k === "storeLocal" && plan.skipGet.get(mid)?.some((p) => p.producer === nextBin) === true) {
          if (mid.dst !== acc) break;
          tail = k2;
          break;
        }
        if (!chainSpanNeutral(mid, acc)) break;
      }
      if (tail < 0) continue;
      accSteps.push({ instrs, store, bin, nextBin, tail: instrs[tail]!, acc, accOnRhs: nextBin.rhs === acc, storeAt: i, nextAt: next, tailAt: tail });
    }
  }

  // The span law, checked against the CURRENT candidate set: one open span
  // (from, to) exclusive of both ends. `feed` undefined is the tail span —
  // nothing may park above the tail store's pop; otherwise it is the next
  // member — deferred feeders may park provided each one's single-reader
  // chain terminates at that member (law (a): only values folded into the
  // consumer may park in the span).
  const spanClean = (step: AccStep, from: number, to: number, feed: IrInstr | undefined): boolean => {
    const instrs = step.instrs;
    const feedsMember = (idx: number, instr: IrInstr): boolean => {
      if (feed === undefined) return false;
      const dst = producerDst(instr);
      if (dst === undefined) return false;
      const reader = readerIndexOf.get(instrs)!.get(dst);
      if (reader === undefined || reader === instr) return false;
      if (reader === feed) return true;
      for (let k = idx + 1; k < to; k++) {
        if (instrs[k] === reader) {
          if (!plan.deferSet.has(reader)) return false;
          return feedsMember(k, reader);
        }
      }
      return false;
    };
    for (let m = from; m < to; m++) {
      const mid = instrs[m]!;
      // Never emits: parks nothing, pops nothing.
      if (plan.skipInstr.has(mid)) continue;
      // Another chain's skipped store: its producer's ride would park past
      // this span's consumer.
      if (plan.skipStore.has(mid)) return false;
      if (plan.deferSet.has(mid)) {
        if (!chainSpanNeutral(mid, step.acc)) return false;
        if (!feedsMember(m, mid)) return false;
        continue;
      }
      // A plain emitting mid: stack-neutral (the span discipline refuses
      // control flow and acc reads/writes), and it consumes no parked value
      // — a folded pair on it would pop some other chain's ride.
      if (plan.skipGet.has(mid)) return false;
      if (!chainSpanNeutral(mid, step.acc)) return false;
    }
    return true;
  };

  if (accSteps.length > 0) {
    for (const step of accSteps) {
      plan.skipStore.add(step.store);
      let pairs = plan.skipGet.get(step.nextBin);
      if (pairs === undefined) {
        pairs = [];
        plan.skipGet.set(step.nextBin, pairs);
      }
      pairs.push({ local: step.acc, second: step.accOnRhs });
    }
    // Validation fixpoint over the full candidate set. Each round drops
    // every step whose two spans break; drops can cascade (a dropped step's
    // store re-enters another step's span), so the loop runs until stable —
    // each round removes at least one step or ends the loop.
    for (;;) {
      let dropped = false;
      for (const step of accSteps) {
        if (!plan.skipStore.has(step.store)) continue;
        // The list positions were fixed at discovery (the plan's walks only
        // annotate; no IR moves), so the spans are pure index arithmetic.
        if (
          !spanClean(step, step.storeAt + 1, step.nextAt, step.nextBin) ||
          !spanClean(step, step.nextAt + 1, step.tailAt, undefined)
        ) {
          plan.skipStore.delete(step.store);
          const pairs = plan.skipGet.get(step.nextBin);
          if (pairs !== undefined) {
            const at = pairs.findIndex((p) => p.producer === undefined && p.local === step.acc);
            if (at >= 0) pairs.splice(at, 1);
            if (pairs.length === 0) plan.skipGet.delete(step.nextBin);
          }
          dropped = true;
        }
      }
      if (!dropped) break;
    }
  }
  return plan;
}

/** Whether `instr` writes `local` (the accumulator-chain span checks). */
function writesLocal(instr: IrInstr, local: number): boolean {
  switch (instr.k) {
    case "storeLocal":
      return instr.dst === local;
    case "declareLocal":
      return instr.local === local;
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
    case "dup":
      return instr.dst === local;
    default:
      return producerDst(instr) === local;
  }
}

/**
 * Whether one chain-span instruction is emission-neutral for the fused
 * accumulator: its emission neither opens a control frame (an `if`/`while`
 * block starts with an empty operand frame and could not carry the parked
 * value), jumps (a `return`/`leaveBlock` ends the straight-line span), nor
 * touches `acc` (reads would see the stale local; writes would clobber the
 * chain). Every other kind's straight-line emission is push/pop balanced.
 */
function chainSpanNeutral(instr: IrInstr, acc: number): boolean {
  if (instr.k === "if" || instr.k === "while" || instr.k === "blockScope" || instr.k === "return" || instr.k === "leaveBlock") {
    return false;
  }
  return !instrReadsLocal(instr, acc) && !writesLocal(instr, acc);
}

/**
 * Whether `op`/`wasm` negates into a single wasm comparison. Float `lt` and
 * `ge` disagree on NaN operands (both false), so floats only ever invert
 * equality; integer comparisons — signed and unsigned — negate exactly
 * (`ult(x, y)` is the exact negation of `uge(x, y)`, and so around).
 */
function isInvertibleComparison(op: IrBinOp, wasm: WasmVal): boolean {
  if (wasm === "f32" || wasm === "f64") return op === "eq" || op === "ne";
  return op === "lt" || op === "le" || op === "gt" || op === "ge" || op === "eq" || op === "ne" || op === "lt_u" || op === "le_u" || op === "gt_u" || op === "ge_u";
}

/** The negation table for `isInvertibleComparison` ops. */
const INVERT_CMP: ReadonlyMap<IrBinOp, IrBinOp> = new Map([
  ["lt", "ge"],
  ["le", "gt"],
  ["gt", "le"],
  ["ge", "lt"],
  ["eq", "ne"],
  ["ne", "eq"],
  ["lt_u", "ge_u"],
  ["le_u", "gt_u"],
  ["gt_u", "le_u"],
  ["ge_u", "lt_u"],
]);

class FuncEmitter {
  private readonly fn: IrFunc;
  private readonly funcIndices: Map<string, number>;
  /** Shared type table, for call_indirect signature indices. */
  private readonly types: TypeTable;
  private readonly wasmLocalOf = new Map<number, number>();
  /** The declared local slots' valtype bytes (the scan reads them). */
  readonly localTypes: number[] = [];
  /**
   * True once the body wrote a v128 local slot or any `0xFD`-prefixed
   * (SIMD) opcode — the emitter's record that the module needs the `simd`
   * wasm feature, read after the code section is built to decide whether
   * the `rho_abi` section records it (see `recordedWasmFeatures`).
   */
  usesV128 = false;
  private readonly w = new ByteWriter();
  /** Current control-block depth relative to the function body. */
  private depth = 0;
  /** Stack of enclosing while-loops recording block depths for break/continue. */
  private readonly loops: { breakDepth: number; continueDepth: number }[] = [];
  /** Enclosing `blockScope` regions, as block depths, for `leaveBlock`. */
  private readonly scopes: number[] = [];
  /** The function's inline-access decisions and cleanup pairs. */
  private readonly plan: FnPlan;
  /** True for `main`: its prologue clears any pending trap record. */
  private readonly resetTrapRecord: boolean;
  /**
   * True when the stack-budget check is on and this function's prologue
   * RESETS g_stack to 0 before charging its own frame: `main` and every
   * root-module `pub fn` export (instance entries — globals persist across
   * calls, so a prior trapped call's never-discharged frames must not
   * poison re-entry). The reset is unconditional because a prologue cannot
   * tell a host entry from an internal call; see `EmitOptions.stackBudget`.
   */
  private readonly resetStackBytes: boolean;
  /**
   * True in a debug build (the shadow call stack on) when this function's
   * prologue RESETS the trace entry count to 0 before its body runs: `main`
   * and every root-module `pub fn` export — the same instance entries that
   * reset g_stack, for the same reason (globals persist across calls, so a
   * prior trapped call's never-popped entries must not poison re-entry).
   * A reset function's own return paths never pop (its invocation entered
   * through no pushed entry); every other function's return paths pop the
   * innermost entry, guarded so a count already reset to 0 by an exported
   * callee cannot drive the count negative — the same restart law the
   * budget's reset documents, minus its underflow.
   */
  private readonly resetTraceCount: boolean;
  /**
   * The pool address and byte length of this function's own name in a debug
   * build — the words every call site in this function pushes as the entry's
   * caller-name pair (the frame an entry describes was executing THIS
   * function). Undefined when the build carries no trace (release) or the
   * lowering left no name (none does today: every FuncEmitter-emitted
   * function is lowered, and the lowering interns every lowered name).
   */
  private readonly traceName: { ptr: number; len: number } | undefined;
  /**
   * The function's frame slots in 8-byte units — every parameter slot (value
   * structs flatten) plus every declared local slot, a v128 slot weighing two
   * units (16 bytes) and everything else one. Combined with the emitted
   * body's peak operand-stack depth (measured from the bytes after emission)
   * this is the `8 × (locals + peak depth)` half of the frame size the
   * budget check charges; `FRAME_FIXED_OVERHEAD_BYTES` adds the engine's
   * share. Set in the constructor; read by the code-section loop.
   */
  readonly frameSlotUnits: number;
  /** Byte offsets of the frameBytes placeholders this emitter wrote. */
  private readonly frameBytePatchOffsets: number[] = [];
  /**
   * The run-report counter context (`EmitOptions.counters`): the table's
   * base address, this function's ordinal in it, and the absolute indices
   * of the allocating runtime helpers. Undefined in a build without the
   * instrumentation, which is every build but an instrumented run.
   */
  private readonly counters: { base: number; ordinal: number; allocating: ReadonlySet<number> } | undefined;

  constructor(
    fn: IrFunc,
    funcIndices: Map<string, number>,
    types: TypeTable,
    plan: FnPlan,
    resetTrapRecord = false,
    counters?: { base: number; ordinal: number; allocating: ReadonlySet<number> },
  ) {
    this.fn = fn;
    this.funcIndices = funcIndices;
    this.types = types;
    this.plan = plan;
    this.resetTrapRecord = resetTrapRecord;
    this.counters = counters;
    this.resetStackBytes = stackEmit.on && (fn.name === "main" || fn.exported === true);
    this.resetTraceCount = traceEmit && (fn.name === "main" || fn.exported === true);
    this.traceName = traceEmit ? traceNamesEmit?.get(fn.name) : undefined;

    // Assign Wasm local indices: params first (skipping unit params), then
    // non-param locals. A VALUE STRUCT local (an inline group) takes ONE
    // wasm slot per scalar member, consecutive in `valueStructMembers`
    // order — the order every group instruction, call operand and
    // parameter-ABI entry uses; `wasmLocalOf` records the member 0 slot and
    // the group instructions address member k at base + k. An empty value
    // struct (wasm "none") takes zero slots, like unit.
    let nextIdx = 0;
    let frameUnits = 0;
    for (const p of fn.params) {
      if (p.wasm === "none") continue;
      // A GROUP-typed param (a value struct, or an inline enum) rides the
      // signature flattened (the function-section builder spells one entry
      // per member) — the members occupy consecutive slots but are NOT
      // re-declared in the locals section.
      const pMembers = groupTypeMembers(p.type);
      if (pMembers !== undefined) {
        this.wasmLocalOf.set(p.index, nextIdx);
        for (const m of pMembers) {
          frameUnits += m.wasm === "v128" ? 2 : 1;
          nextIdx++;
        }
        continue;
      }
      this.wasmLocalOf.set(p.index, nextIdx++);
      frameUnits += p.wasm === "v128" ? 2 : 1;
    }
    for (const l of fn.locals) {
      if (l.isParam) continue;
      if (l.wasm === "none") continue;
      const members = groupTypeMembers(l.type);
      if (members !== undefined) {
        this.wasmLocalOf.set(l.index, nextIdx);
        for (const m of members) {
          this.localTypes.push(valTypeByte(m.wasm));
          if (m.wasm === "v128") this.usesV128 = true;
          frameUnits += m.wasm === "v128" ? 2 : 1;
          nextIdx++;
        }
        continue;
      }
      this.wasmLocalOf.set(l.index, nextIdx++);
      this.localTypes.push(valTypeByte(l.wasm));
      if (l.wasm === "v128") this.usesV128 = true;
      frameUnits += l.wasm === "v128" ? 2 : 1;
    }
    this.frameSlotUnits = frameUnits;
  }

  private wIdx(irLocalIndex: number): number | undefined {
    return this.wasmLocalOf.get(irLocalIndex);
  }

  /**
   * One width-mismatch word cast, from the slot word just pushed to the
   * consumer's own declared type: float pairs bit-reinterpret, integer
   * pairs wrap (an i32 word out of an i64-declared slot) or zero-extend
   * (an i32 word into an i64-declared slot) — both bit-preserving for the
   * word itself, the extra lane only pads. Same-width words emit nothing.
   */
  private emitWidthCast(srcW: WasmVal | undefined, dstW: WasmVal): void {
    if (srcW === undefined || srcW === dstW) return;
    if (dstW === "i32" && srcW === "f32") this.w.byte(OP_I32_REINTERPRET_F32);
    else if (dstW === "f32" && srcW === "i32") this.w.byte(OP_F32_REINTERPRET_I32);
    else if (dstW === "i64" && srcW === "f64") this.w.byte(OP_I64_REINTERPRET_F64);
    else if (dstW === "f64" && srcW === "i64") this.w.byte(OP_F64_REINTERPRET_I64);
    else if (dstW === "i32" && srcW === "i64") this.w.byte(OP_I32_WRAP_I64);
    else if (dstW === "i64" && srcW === "i32") this.w.byte(OP_I64_EXTEND_I32_U);
  }

  private isHeap(irLocalIndex: number): boolean {
    return this.fn.locals[irLocalIndex]?.heap === true;
  }

  /**
   * One run-report counter increment (`EmitOptions.counters`): a balanced
   * load-add-store over this function's word for `kind` — 0 allocations,
   * 1 dups, 2 drops — leaving the operand stack exactly as it found it, so
   * a bump can sit directly after any call site (a result the call left on
   * the stack stays put underneath). No-op in a build without the
   * instrumentation; the sites are the function's own RC traffic and
   * allocations — the IR-level dup/drop instructions, the object
   * constructions, the inlined element-access sites, and the calls to
   * allocating runtime helpers (`allocatingHelpers`).
   */
  private bumpCounters(kind: 0 | 1 | 2): void {
    if (this.counters === undefined) return;
    const w = this.w;
    const addr = this.counters.base + this.counters.ordinal * 12 + kind * 4;
    // Address twice: the load consumes one copy, the store pops the other
    // under the incremented value — net zero on the operand stack.
    w.byte(OP_I32_CONST).s32(addr);
    w.byte(OP_I32_CONST).s32(addr);
    w.byte(OP_I32_LOAD).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }

  /**
   * One coverage counter increment (`EmitOptions.coverage`, the `covSlot`
   * stamp the lowering left at a statement boundary): the same balanced
   * load-add-store `bumpCounters` uses, against the statement slot's word
   * in the counter region — leaving the operand stack exactly as it found
   * it, so the bump sits directly at the boundary whatever the statement's
   * own code does around it. No import and no host callback ride the bump:
   * the whole per-statement cost is these three instructions. No-op in a
   * build without the instrumentation.
   */
  private bumpCoverage(slot: number): void {
    if (covEmitBase < 0) return;
    const w = this.w;
    const addr = covEmitBase + slot * 4;
    w.byte(OP_I32_CONST).s32(addr);
    w.byte(OP_I32_CONST).s32(addr);
    w.byte(OP_I32_LOAD).u32(2).u32(0);
    w.byte(OP_I32_CONST).s32(1);
    w.byte(OP_I32_ADD);
    w.byte(OP_I32_STORE).u32(2).u32(0);
  }

  /**
   * The scalar members of a value-struct IR local (its group): wasm width
   * plus the group-relative byte offset each member occupies when the group
   * is embedded in a heap object. Undefined for anything that is not a
   * group. This is the ONLY source of member widths in this emitter — the
   * placeholder `wasmOf(group) === "i32"` is never trusted. NOTE the two
   * indexings: as LOCAL SLOTS a group's member k lives at `base + k` (the
   * constructor assigns consecutive slots); as MEMORY a member k lives at
   * `offset + m.offset` (alignment may skip bytes, e.g. an i64 member).
   */
  private groupMembers(irLocalIndex: number): { wasm: WasmVal; offset: number }[] | undefined {
    const l = this.fn.locals[irLocalIndex];
    if (l === undefined) return undefined;
    // A group is a value struct (its member list), or an inline enum (its
    // tag word followed by the payload words) — one member order for both.
    return groupTypeMembers(l.type);
  }

  /**
   * The instruction's result store, skipped when the cleanup plan defers it:
   * the value stays on the operand stack for the paired consumer instead of
   * round-tripping through the local.
   */
  private endDst(instr: IrInstr, dst: number | undefined): void {
    if (dst !== undefined && !this.plan.deferSet.has(instr)) {
      this.w.byte(OP_LOCAL_SET).u32(dst);
    }
  }

  /**
   * The wasm locals whose pushes this instruction skips: a folded operand's
   * value already sits on the operand stack (its producer skipped the
   * `local.set`). The planner only pairs operands whose slots exist and whose
   * cases always emit, so a skipped push is always exactly compensated by the
   * producer's un-set.
   */
  private folds(instr: IrInstr): { first: number; second: number } {
    const out = { first: -1, second: -1 };
    const entries = this.plan.skipGet.get(instr);
    if (entries !== undefined) {
      for (const entry of entries) {
        const idx = this.wIdx(entry.local) ?? -1;
        if (entry.second) out.second = idx;
        else out.first = idx;
      }
    }
    return out;
  }

  /**
   * The const-at-use entry for one operand local of `instr`, if the plan
   * inlined a constant there (its bytes emit at the operand site instead of
   * the `local.get`).
   */
  private constAt(instr: IrInstr, irLocal: number): { second: boolean; constInstr: Extract<IrInstr, { k: "const" }> } | undefined {
    const entries = this.plan.constUse.get(instr);
    if (entries === undefined) return undefined;
    return entries.find((entry) => entry.local === irLocal);
  }

  /** Emit a constant instruction's value bytes (no `local.set` tail). */
  private emitConstBytes(instr: Extract<IrInstr, { k: "const" }>): void {
    switch (instr.wasm) {
      case "i32":
        this.w.byte(OP_I32_CONST).s32(Number(instr.value));
        break;
      case "i64":
        this.w.byte(OP_I64_CONST).s64(typeof instr.value === "bigint" ? instr.value : BigInt(instr.value));
        break;
      case "f32":
        this.w.byte(OP_F32_CONST).f32(Number(instr.value));
        break;
      case "f64":
        this.w.byte(OP_F64_CONST).f64(Number(instr.value));
        break;
    }
  }

  /**
   * One scalar operand push, in the plan's order of precedence: an inlined
   * const-at-use entry emits the constant's bytes; a folded pair's operand is
   * already on the operand stack (nothing pushes); anything else is the
   * plain `local.get`. The slot map routes the IR local to its wasm slot, so
   * a value struct's members read through their own slots as always.
   */
  private pushOperand(instr: IrInstr, irLocal: number, second: boolean): void {
    const slot = this.wIdx(irLocal);
    if (slot === undefined) return;
    const use = this.constAt(instr, irLocal);
    if (use !== undefined) {
      this.emitConstBytes(use.constInstr);
      return;
    }
    if (this.folds(instr)[second ? "second" : "first"] !== slot) this.g(slot);
  }

  private zeroIfHeap(irLocalIndex: number): void {
    if (!this.isHeap(irLocalIndex)) return;
    const idx = this.wIdx(irLocalIndex);
    if (idx === undefined) return;
    this.w.byte(OP_I32_CONST).s32(0);
    this.w.byte(OP_LOCAL_SET).u32(idx);
  }

  emit(): Uint8Array {
    this.w.raw(encodeLocals(this.localTypes));
    if (this.resetTrapRecord) {
      // Entry into the program clears any trap record a previous call left
      // pending: the record is write-on-trap, so a host that re-runs main
      // (or runs it after an earlier trapped call) never reports a stale one.
      this.w.byte(OP_I32_CONST).s32(TRAP_RECORD_ADDR).byte(OP_I32_CONST).s32(TRAP_KIND_NONE).byte(OP_I32_STORE).u32(2).u32(0);
    }
    if (this.resetTraceCount) {
      // The instance-entry reset (see resetTraceCount): a prior trapped
      // call's entries were never popped — the trap unwound without running
      // any return path — so the count starts this entry from 0. The
      // reservation (base and capacity cells) is kept; only the count
      // restarts.
      this.w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_CONST).s32(0).byte(OP_I32_STORE).u32(2).u32(0);
    }
    if (stackEmit.on) {
      if (this.resetStackBytes) {
        // The instance-entry reset (see resetStackBytes): a trap unwinds the
        // whole wasm stack without running any return path, so the counter
        // would stay wherever the trap found it.
        this.w.byte(OP_I32_CONST).s32(0).byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
      }
      // Prologue: charge this frame, then trap (kind 4) when the charge would
      // pass the budget. The record names the budget, the bytes charged so
      // far (the running total BEFORE this frame — the example shape "used
      // 520192 of 524288" leaves the failing frame's size implicit), and this
      // function's declaration — the entry whose prologue discovered the
      // overflow, which for runaway recursion is the recursive function.
      // frameBytes is only known after the body exists (its peak operand-
      // stack depth is measured from the emitted bytes), so both sites carry
      // a placeholder the code-section loop patches; the fixed-width form
      // keeps every byte after it in place.
      this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
      this.frameBytesConst();
      this.w.byte(OP_I32_ADD);
      this.w.byte(OP_I32_CONST).s32(stackEmit.budget);
      this.w.byte(OP_I32_GT_U);
      this.w.byte(OP_IF).byte(BLOCK_VOID);
      this.w.byte(OP_I32_CONST).s32(TRAP_KIND_STACK);
      this.w.byte(OP_I32_CONST).s32(stackEmit.budget);
      this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
      this.w.byte(OP_I32_CONST).s32(this.fn.declSpan?.start ?? 0);
      this.w.byte(OP_I32_CONST).s32(0);
      this.w.byte(OP_I32_CONST).s32(0);
      this.w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
      this.w.byte(OP_END);
      // The charge itself: g_stack += frameBytes (the frame that fits).
      this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
      this.frameBytesConst();
      this.w.byte(OP_I32_ADD);
      this.w.byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
    }
    this.emitList(this.fn.body);
    if (stackEmit.on) {
      // The implicit return path (a unit body with no tail falls off the
      // end): discharge this frame. Explicit `return`s discharge in their own
      // lowering.
      this.popStackBytes();
    }
    if (traceEmit) {
      // The implicit return path's shadow entry: the call this function
      // answered pushed one entry, which its return pops (guardedly — see
      // popTraceEntry). A reset function (main, an export) pushed nothing
      // and pops nothing.
      this.popTraceEntry();
    }
    this.w.byte(OP_END);
    return this.w.bytes;
  }

  /**
   * `i32.const <frameBytes>` — the immediate as a fixed-width placeholder,
   * its byte offset recorded for `patchFrameBytes` (the value is only known
   * after the body exists). The +1 skips the opcode byte.
   */
  private frameBytesConst(): void {
    this.frameBytePatchOffsets.push(this.w.length + 1);
    this.w.byte(OP_I32_CONST).constPlaceholder();
  }

  /** Discharge one frame off the stack counter (every return path emits this). */
  private popStackBytes(): void {
    this.w.byte(OP_GLOBAL_GET).u32(GLOBAL_STACK_BYTES);
    this.frameBytesConst();
    this.w.byte(OP_I32_SUB);
    this.w.byte(OP_GLOBAL_SET).u32(GLOBAL_STACK_BYTES);
  }

  /**
   * Push this frame's shadow entry (debug builds only): the enclosing
   * function's pool-interned name plus the call site's source offset, handed
   * to `__rho_trace_push` BEFORE the arguments are evaluated, so a trap
   * anywhere in the call's own evaluation — an argument's bounds check, the
   * callee's depth-checked prologue, the callee's body — leaves the entry
   * describing the call in flight. Emitted ahead of the argument pushes, so
   * it never interleaves with them (any folded operand already on the
   * operand stack stays untouched: the helper consumes its own three words).
   */
  private pushTraceEntry(siteOffset: number): void {
    const name = this.traceName;
    this.w.byte(OP_I32_CONST).s32(name?.ptr ?? 0);
    this.w.byte(OP_I32_CONST).s32(name?.len ?? 0);
    this.w.byte(OP_I32_CONST).s32(siteOffset);
    this.w.byte(OP_CALL).u32(rt(FN_RHO_TRACE_PUSH));
  }

  /**
   * Pop the innermost shadow entry (debug builds only, every return path of
   * a non-reset function): the branchless law `count -= (count != 0)` — the
   * guard keeps a prologue reset an exported callee performed mid-chain from
   * driving the count negative (its law mirrors the budget's: a chain that
   * passes through an exported function restarts the count, and the frames
   * above that boundary are gone by design). Two loads against one branch:
   * the plain paths stay straight-line code.
   */
  private popTraceEntry(): void {
    if (this.resetTraceCount) return;
    this.w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT);
    this.w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_LOAD).u32(2).u32(0);
    this.w.byte(OP_I32_CONST).s32(TRACE_STACK_COUNT).byte(OP_I32_LOAD).u32(2).u32(0);
    this.w.byte(OP_I32_CONST).s32(0).byte(OP_I32_NE);
    this.w.byte(OP_I32_SUB);
    this.w.byte(OP_I32_STORE).u32(2).u32(0);
  }

  /**
   * The instrumented build's step hook (debugStepEmit set): the
   * `debugStep`-stamped call the lowering left at a statement boundary.
   * Emits, in order:
   *   1. one spill store per local the site names — the local's current
   *      value (a boxed cell's value loads out of the cell pointer first)
   *      into its 8-byte slot in the frame's shadow block;
   *   2. the two id operands the import signature carries — this frame's
   *      id, then the statement's id;
   *   3. the import call itself, a plain `call` of the `rho_debug.step`
   *      extern the reachability walk kept.
   * The host import names the stop from the two ids alone and reads the
   * slots (typed by the `rho_debug` section) to render the locals. A local
   * whose wasm slot the emitter never assigned (its value provably dead)
   * skips its store; the section still describes it, the slot reading as
   * whatever an earlier site last wrote.
   */
  private emitDebugStep(instr: Extract<IrInstr, { k: "call" }>, calleeIdx: number): void {
    const stmtId = instr.debugStep;
    if (stmtId === undefined) return; // unreachable: the call path checks the stamp first
    const ctx = debugStepEmit!;
    const frame = ctx.frames.get(this.fn.name);
    const site = frame?.steps.find((s) => s.stmt === stmtId);
    if (frame !== undefined && site !== undefined) {
      for (const local of site.locals) {
        this.emitStepSpill(local, ctx.base + frame.base + local.slot);
      }
    }
    // The ids the import signature carries, in order. A stamped call's
    // function always has a frame (the sites mint it), so the fallback id
    // below is defensive only.
    this.w.byte(OP_I32_CONST).s32(frame?.id ?? 0);
    this.w.byte(OP_I32_CONST).s32(stmtId);
    this.w.byte(OP_CALL).u32(calleeIdx);
  }

  /** One shadow-slot spill: the value (directly from the local's slot, or
   * loaded out of a boxed cell's field) stored to the absolute shadow
   * address. The slot is 8 bytes wide; a 4-byte value fills its low half
   * and the section's `wasm` width tells the host how many bytes to read.
   * A boxed cell's value loads at the VALUE's own width — the pointer local
   * feeds a `local.wasm` load at the cell's field offset, so an i64 or f64
   * box spills whole, never truncated to the pointer's i32. */
  private emitStepSpill(local: DebugStepLocal, addr: number): void {
    const idx = this.wIdx(local.local);
    if (idx === undefined) return;
    this.w.byte(OP_I32_CONST).s32(addr);
    this.w.byte(OP_LOCAL_GET).u32(idx);
    if (local.cellOffset !== undefined) {
      const ld = loadOp(local.wasm);
      this.w.byte(ld.op).u32(ld.align).u32(local.cellOffset);
    }
    const st = storeOp(local.wasm);
    this.w.byte(st.op).u32(st.align).u32(0);
  }

  /**
   * Patch every frameBytes placeholder this emitter wrote to `frameBytes` —
   * the code-section loop calls it after measuring the body's peak
   * operand-stack depth from the emitted bytes. The fixed-width placeholders
   * keep the layout stable, and the count is asserted consumed so a prologue
   * site that forgot to record its offset cannot ship with a stale 0.
   */
  patchFrameBytes(frameBytes: number): void {
    if (this.frameBytePatchOffsets.length === 0) {
      throw new Error(`internal: function '${this.fn.name}' has no frameBytes placeholders to patch`);
    }
    for (const offset of this.frameBytePatchOffsets) {
      this.w.patchS32(offset, frameBytes);
    }
    this.frameBytePatchOffsets.length = 0;
  }

  /**
   * Emit `instrs` as wasm bytes. Driven by an explicit work stack: lowered
   * match arms nest one `if` per arm, so a recursive walk would overflow the
   * compiler stack on very large matches. `if`/`while` instructions push
   * their branch lists plus the marker steps that emit the surrounding
   * `else`/`end` bytes, producing exactly the byte sequence the recursive
   * form produced — `depth` and `loops` are read at marker time, so relative
   * branch offsets stay identical.
   */
  private emitList(instrs: IrInstr[]): void {
    const stack: EmitStep[] = [{ kind: "list", instrs, i: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      if (top.kind === "list") {
        if (top.i >= top.instrs.length) {
          stack.pop();
          continue;
        }
        const instr = top.instrs[top.i++]!;
        switch (instr.k) {
          case "if": {
            // A sign-fix-folded `if` is not emitted at all (its whole branch
            // structure goes with it — see the zeroExt plan entries).
            if (this.plan.skipInstr.has(instr)) break;
            const cond = this.wIdx(instr.cond);
            if (cond === undefined) break;
            this.w.byte(OP_LOCAL_GET).u32(cond);
            this.w.byte(OP_IF).byte(BLOCK_VOID);
            this.depth++;
            // Top of stack runs first: then-list, else marker, else list, end.
            stack.push({ kind: "endIf" });
            if (instr.else.length > 0) {
              stack.push({ kind: "list", instrs: instr.else, i: 0 });
              stack.push({ kind: "elseMark" });
            }
            stack.push({ kind: "list", instrs: instr.then, i: 0 });
            break;
          }
          case "while": {
            const cond = this.wIdx(instr.cond);
            if (cond === undefined) break;
            this.w.byte(OP_BLOCK).byte(BLOCK_VOID);
            this.depth++;
            const breakDepth = this.depth;
            this.w.byte(OP_LOOP).byte(BLOCK_VOID);
            this.depth++;
            const continueDepth = this.depth;
            this.loops.push({ breakDepth, continueDepth });
            // Execution order: condition list, condition test, body list,
            // back-edge, loop/block ends.
            stack.push({ kind: "endWhile" });
            stack.push({ kind: "brCont" });
            stack.push({ kind: "list", instrs: instr.body, i: 0 });
            // The condition producer's fold: its value is already on the
            // operand stack (its trailing local.set was planned away), so the
            // test emits only the eqz — or nothing at all when the producer
            // comparison was planned inverted (invertCmp: br_if consumes the
            // negated compare directly).
            const condProd = instr.condInstrs[instr.condInstrs.length - 1];
            stack.push({
              kind: "condTest",
              cond: this.plan.condFold.has(instr) ? -1 : cond,
              eqz: !(condProd !== undefined && this.plan.invertCmp.has(condProd)),
            });
            stack.push({ kind: "list", instrs: instr.condInstrs, i: 0 });
            break;
          }
          case "blockScope": {
            // The inliner's early-return region: a plain void block that the
            // rewritten `leaveBlock`s branch out of (see ir.ts). The call's
            // value rides a local, so the block type is void.
            this.w.byte(OP_BLOCK).byte(BLOCK_VOID);
            this.depth++;
            this.scopes.push(this.depth);
            stack.push({ kind: "endScope" });
            stack.push({ kind: "list", instrs: instr.body, i: 0 });
            break;
          }
          default:
            if (!this.plan.skipInstr.has(instr)) {
              this.emitInstr(instr);
            }
        }
        continue;
      }
      stack.pop();
      switch (top.kind) {
        case "elseMark":
          this.w.byte(OP_ELSE);
          break;
        case "endIf":
          this.depth--;
          this.w.byte(OP_END);
          break;
        case "condTest":
          // cond -1: the condition producer folded — its value is on the
          // operand stack already (see the while case). eqz false: the
          // producer comparison was emitted inverted, so br_if consumes it
          // directly.
          if (top.cond >= 0) this.w.byte(OP_LOCAL_GET).u32(top.cond);
          if (top.eqz) this.w.byte(OP_I32_EQZ);
          this.w.byte(OP_BR_IF).u32(1); // break out of outer block
          break;
        case "brCont":
          this.w.byte(OP_BR).u32(0); // continue loop
          break;
        case "endWhile":
          this.loops.pop();
          this.depth--;
          this.w.byte(OP_END); // end loop
          this.depth--;
          this.w.byte(OP_END); // end block
          break;
        case "endScope":
          this.scopes.pop();
          this.depth--;
          this.w.byte(OP_END); // end block
          break;
      }
    }
  }

  private emitInstr(instr: IrInstr): void {
    const w = this.w;
    switch (instr.k) {
      case "const": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        switch (instr.wasm) {
          case "i32":
            w.byte(OP_I32_CONST).s32(Number(instr.value));
            break;
          case "i64":
            w.byte(OP_I64_CONST).s64(
              typeof instr.value === "bigint" ? instr.value : BigInt(instr.value),
            );
            break;
          case "f32":
            w.byte(OP_F32_CONST).f32(Number(instr.value));
            break;
          case "f64":
            w.byte(OP_F64_CONST).f64(Number(instr.value));
            break;
        }
        this.endDst(instr, dst);
        return;
      }

      case "loadStaticString": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // A plain pointer to the immortal pool object: no call, no allocation.
        w.byte(OP_I32_CONST).s32(STRING_POOL_BASE + instr.dataOffset);
        this.endDst(instr, dst);
        return;
      }

      case "concatN": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        for (const piece of instr.pieces) {
          // Through the slot map like every other operand read: IR local
          // indices and wasm slots diverge once a value struct's group
          // takes more than one slot.
          const slot = this.wIdx(piece);
          if (slot === undefined) continue;
          w.byte(OP_LOCAL_GET).u32(slot);
        }
        w.byte(OP_CALL).u32(this.concatNArity(instr));
        // The concat helper allocates its result string — an allocation this
        // function's code caused (its counter word records it).
        this.bumpCounters(0);
        this.endDst(instr, dst);
        return;
      }

      case "allocStruct": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        w.byte(OP_I32_CONST).s32(instr.size);
        w.byte(OP_I32_CONST).s32(instr.typeId);
        emitAllocSiteArg(w, instr.site ?? 0);
        w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
        this.bumpCounters(0);
        w.byte(OP_LOCAL_SET).u32(dst);

        for (const field of instr.fields) {
          // A value-struct FIELD of a heap struct stores member-wise at the
          // field's own offsets (the layout laid the members inline there).
          const srcMembers = this.groupMembers(field.src);
          if (srcMembers !== undefined) {
            for (let k = 0; k < srcMembers.length; k++) {
              const src = this.wIdx(field.src);
              if (src === undefined) continue;
              const st = storeOp(srcMembers[k]!.wasm);
              w.byte(OP_LOCAL_GET).u32(dst);
              w.byte(OP_LOCAL_GET).u32(src + k);
              w.byte(st.op).u32(st.align).u32(field.offset + srcMembers[k]!.offset);
            }
            continue;
          }
          const src = this.wIdx(field.src);
          if (src === undefined) continue;
          const st = storeOp(field.wasm);
          w.byte(OP_LOCAL_GET).u32(dst);
          w.byte(OP_LOCAL_GET).u32(src);
          w.byte(st.op).u32(st.align).u32(field.offset);
          this.zeroIfHeap(field.src);
        }
        return;
      }

      case "allocEnum": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // The variant rides the type-tag word's high half (`typeId | (variant
        // << 16)`, see ENUM_VARIANT_SHIFT in types.ts) — one store lays the
        // whole discriminant down and payload slots start at +12, so an
        // enum object is `align8(12 + payload)` (16 B for any scalar or
        // pointer payload) instead of 12 + tag + payload.
        w.byte(OP_I32_CONST).s32(instr.size);
        w.byte(OP_I32_CONST).s32((instr.typeId & TYPE_TAG_LOW_MASK) | (instr.variantTag << 16));
        emitAllocSiteArg(w, instr.site ?? 0);
        w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
        this.bumpCounters(0);
        w.byte(OP_LOCAL_SET).u32(dst);

        for (const payload of instr.payloads) {
          const src = this.wIdx(payload.src);
          if (src === undefined) continue;
          // A GROUP payload (a value struct, or an inline enum riding a
          // boxed enum's slot) stores member-wise at the slot's own offsets —
          // the layout embedded the group's members there, the same rule a
          // heap struct's value-struct field follows.
          const srcMembers = this.groupMembers(payload.src);
          if (srcMembers !== undefined) {
            for (let k = 0; k < srcMembers.length; k++) {
              const st = storeOp(srcMembers[k]!.wasm);
              w.byte(OP_LOCAL_GET).u32(dst);
              w.byte(OP_LOCAL_GET).u32(src + k);
              w.byte(st.op).u32(st.align).u32(payload.offset + srcMembers[k]!.offset);
            }
            continue;
          }
          const st = storeOp(payload.wasm);
          w.byte(OP_LOCAL_GET).u32(dst);
          w.byte(OP_LOCAL_GET).u32(src);
          w.byte(st.op).u32(st.align).u32(payload.offset);
          this.zeroIfHeap(payload.src);
        }
        return;
      }

      case "loadLocal": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        // A value-struct copy is the group's plain member copies: one
        // local.get/local.set pair per scalar member, in member order.
        const members = this.groupMembers(instr.dst);
        if (members !== undefined) {
          for (let k = 0; k < members.length; k++) {
            w.byte(OP_LOCAL_GET).u32(src + k);
            w.byte(OP_LOCAL_SET).u32(dst + k);
          }
          return;
        }
        this.pushOperand(instr, instr.src, false);
        this.endDst(instr, dst);
        return;
      }

      case "dup": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        const weak = isWeak(this.fn.locals[instr.src]!.type);
        w.byte(OP_LOCAL_GET).u32(src);
        w.byte(OP_LOCAL_TEE).u32(dst);
        w.byte(OP_CALL).u32(rt(weak ? FN_RHO_WEAK_DUP : FN_RHO_DUP));
        this.bumpCounters(1);
        return;
      }

      case "dupReg": {
        const reg = this.wIdx(instr.reg);
        if (reg === undefined) return;
        const weak = isWeak(this.fn.locals[instr.reg]!.type);
        w.byte(OP_LOCAL_GET).u32(reg);
        w.byte(OP_CALL).u32(rt(weak ? FN_RHO_WEAK_DUP : FN_RHO_DUP));
        this.bumpCounters(1);
        return;
      }

      case "storeLocal": {
        // An accumulator-chain store is not emitted: the running value stays
        // on the operand stack (see the skipStore plan entries).
        if (this.plan.skipStore.has(instr)) return;
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        // A value-struct assignment is the group's plain member copies (the
        // group value never moves as a unit — there is no unit to move).
        const members = this.groupMembers(instr.dst);
        if (members !== undefined) {
          for (let k = 0; k < members.length; k++) {
            w.byte(OP_LOCAL_GET).u32(src + k);
            w.byte(OP_LOCAL_SET).u32(dst + k);
          }
          return;
        }
        this.pushOperand(instr, instr.src, false);
        w.byte(OP_LOCAL_SET).u32(dst);
        if (instr.dst !== instr.src) {
          this.zeroIfHeap(instr.src);
        }
        return;
      }

      // ------------------------------------------------------------------
      // Value structs: the group shapes. All three touch non-heap locals
      // only, and lower to plain local.get/local.set pairs — the zero-heap,
      // zero-RC performance law of the value lane.
      // ------------------------------------------------------------------

      case "groupInit": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        for (let k = 0; k < instr.fields.length; k++) {
          const field = instr.fields[k]!;
          const src = this.wIdx(field.src);
          if (src === undefined) continue;
          w.byte(OP_LOCAL_GET).u32(src);
          w.byte(OP_LOCAL_SET).u32(dst + k);
          this.zeroIfHeap(field.src);
        }
        return;
      }

      case "enumInit": {
        // The inline enum's group assembly: the tag word lands in member 0,
        // then each payload slot's words copy into the member span the
        // def's member layout names (a scalar slot is one word; a group
        // payload copies member-wise from its own consecutive slots).
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        w.byte(OP_I32_CONST).s32(instr.tag);
        w.byte(OP_LOCAL_SET).u32(dst);
        const dstType = this.fn.locals[instr.dst]?.type;
        if (dstType === undefined || dstType.kind !== "enum") return;
        instr.payloads.forEach((payload, slot) => {
          const src = this.wIdx(payload.src);
          if (src === undefined) return;
          const span = inlineEnumSlotSpan(dstType.def, slot);
          const srcMembers = this.groupMembers(payload.src);
          const words = srcMembers !== undefined ? srcMembers.length : 1;
          for (let k = 0; k < words; k++) {
            w.byte(OP_LOCAL_GET).u32(src + k);
            // The destination member slot is declared at the widest
            // variant's member width; a narrower variant's word reinterprets
            // to that declared type (the Err payload's tag word sits where
            // the Ok payload's f32 was laid out).
            const dstW = groupTypeMembers(dstType)?.[span.start + k]?.wasm;
            const srcW = srcMembers !== undefined ? srcMembers[k]?.wasm : payload.wasm;
            if (dstW !== undefined && srcW !== undefined) this.emitWidthCast(srcW, dstW);
            w.byte(OP_LOCAL_SET).u32(dst + span.start + k);
          }
          if (srcMembers === undefined) this.zeroIfHeap(payload.src);
        });
        return;
      }

      case "groupGet": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        // When the destination is itself a group (a whole nested group
        // field read), `dstMember` names its own slot; otherwise the scalar
        // destination takes the value whole.
        const dstMember = instr.dstMember ?? undefined;
        const dstSlot = dstMember !== undefined ? dst + dstMember : dst;
        w.byte(OP_LOCAL_GET).u32(src + instr.member);
        w.byte(OP_LOCAL_SET).u32(dstSlot);
        return;
      }

      case "groupSet": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        w.byte(OP_LOCAL_GET).u32(src);
        w.byte(OP_LOCAL_SET).u32(dst + instr.member);
        this.zeroIfHeap(instr.src);
        return;
      }

      case "declareLocal": {
        const local = this.wIdx(instr.local);
        if (local === undefined) return;
        if (instr.init !== undefined) {
          // A value-struct binding takes its initializer member-wise (the
          // init temp is a group of the same shape).
          const members = this.groupMembers(instr.local);
          if (members !== undefined) {
            const init = this.wIdx(instr.init);
            if (init !== undefined) {
              for (let k = 0; k < members.length; k++) {
                w.byte(OP_LOCAL_GET).u32(init + k);
                w.byte(OP_LOCAL_SET).u32(local + k);
              }
            }
            return;
          }
          const init = this.wIdx(instr.init);
          if (init !== undefined && instr.init !== undefined) {
            this.pushOperand(instr, instr.init, false);
            w.byte(OP_LOCAL_SET).u32(local);
            if (instr.local !== instr.init) {
              this.zeroIfHeap(instr.init);
            }
          }
        } else if (this.isHeap(instr.local)) {
          w.byte(OP_I32_CONST).s32(0);
          w.byte(OP_LOCAL_SET).u32(local);
        }
        return;
      }

      case "binop": {
        const dst = this.wIdx(instr.dst);
        const lhs = this.wIdx(instr.lhs);
        const rhs = this.wIdx(instr.rhs);
        if (dst === undefined || lhs === undefined || rhs === undefined) return;
        if (isPlainIntegerDivision(instr)) {
          // The plain div/rem instruction would trap on a zero divisor (and,
          // for `/`, on the MIN/-1 overflow — never for a masked byte
          // division, whose operands are proven 0..255). Check first; the
          // record names the operands and the division site. The planner
          // never folds operands into these binops, so both locals are set.
          emitDivChecks(w, lhs, rhs, instr.wasm === "i64", instr.op === "div" && instr.mask === undefined, instr.span?.start ?? 0);
        }
        this.pushOperand(instr, instr.lhs, false);
        this.pushOperand(instr, instr.rhs, true);
        if (instr.wasm === "v128") {
          // SIMD: prefix byte + u32 sub-opcode, one instruction per operator.
          const enc = simdBinOpEnc(instr.op);
          if (enc === undefined) throw new Error(`internal: no SIMD opcode for binop '${instr.op}'`);
          this.usesV128 = true;
          w.byte(enc.prefix).u32(enc.sub);
        } else {
          // A while-condition comparison planned inverted (invertCmp): the
          // negated op feeds br_if directly and the test's `i32.eqz` is gone.
          w.byte(
            this.plan.invertCmp.has(instr)
              ? binOpOpcode(INVERT_CMP.get(instr.op)!, instr.wasm)
              : binOpOpcode(instr.op, instr.wasm),
          );
        }
        if (instr.mask) {
          // The narrow law: keep only the result's own width (byte/u16 mask,
          // i8/i16 sign-extend — see emitNarrowReduction).
          emitNarrowReduction(w, instr.mask);
        }
        if (overflowChecksEmit && isOverflowCheckedBinop(instr)) {
          // The debug build's overflow check runs on the wrapped result: tee
          // it into the destination slot (the raw shape's `endDst` store
          // below stays, harmlessly restocking the same value — and when the
          // planner deferred this set, the tee's copy keeps the value on the
          // operand stack for the paired consumer exactly as it was), run
          // the per-op test, and leave the stack as the raw shape had it.
          w.byte(OP_LOCAL_TEE).u32(dst);
          emitOverflowCheck(w, dst, lhs, rhs, instr.wasm === "i64", instr.op as "add" | "sub" | "mul", instr.span!.start);
        }
        this.endDst(instr, dst);
        return;
      }

      case "unop": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        const skipSrc = this.folds(instr).first === src;
        // One operand push shared by every unop arm: the plan's const-at-use
        // entry emits the constant's bytes; a folded pair's operand is already
        // on the stack; anything else is the plain local.get.
        const use = this.constAt(instr, instr.src);
        const pushSrc = (): void => {
          if (use !== undefined) {
            this.emitConstBytes(use.constInstr);
            return;
          }
          if (!skipSrc) w.byte(OP_LOCAL_GET).u32(src);
        };
        if (instr.op === "not") {
          pushSrc();
          w.byte(OP_I32_EQZ);
          this.endDst(instr, dst);
        } else if (instr.op === "neg") {
          // numeric negation
          switch (instr.wasm) {
            case "i32":
              w.byte(OP_I32_CONST).s32(0);
              pushSrc();
              w.byte(OP_I32_SUB);
              break;
            case "i64":
              w.byte(OP_I64_CONST).s64(0n);
              pushSrc();
              w.byte(OP_I64_SUB);
              break;
            case "f32":
              pushSrc();
              w.byte(OP_F32_NEG);
              break;
            case "f64":
              pushSrc();
              w.byte(OP_F64_NEG);
              break;
            case "v128":
              // f32x4.neg: per-lane sign flip, one SIMD instruction.
              pushSrc();
              this.usesV128 = true;
              w.byte(OP_PREFIX_0FD).u32(SUB_F32X4_NEG);
              break;
          }
          if (instr.mask) {
            // The narrow law: keep only the result's own width.
            emitNarrowReduction(w, instr.mask);
          }
          this.endDst(instr, dst);
        } else if (instr.wasm === "v128") {
          // The v128 unops: f32x4.abs (per-lane sign-bit clear) and f32x4.sqrt
          // (per-lane correctly rounded square root) — the float intrinsics'
          // lane twins, each exactly one SIMD instruction.
          const op: Record<string, number> = { sqrt: SUB_F32X4_SQRT, abs: SUB_F32X4_ABS };
          pushSrc();
          this.usesV128 = true;
          w.byte(OP_PREFIX_0FD).u32(op[instr.op] ?? 0);
          this.endDst(instr, dst);
        } else if (instr.wasm === "i32" || instr.wasm === "i64") {
          // The integer bit-count intrinsics (clz/ctz/popcnt): exactly one
          // wasm instruction over the receiver's own width — i32.clz 0x67 /
          // i32.ctz 0x68 / i32.popcnt 0x69 and their i64 twins 0x79/0x7a/0x7b.
          // An all-zero operand answers the width (32 / 64); the result is the
          // receiver's own type, never a trap. (`not` and `neg` above are the
          // other two integer unops; sqrt/abs/... below are float-only.)
          const op: Record<string, number> =
            instr.wasm === "i32"
              ? { clz: OP_I32_CLZ, ctz: OP_I32_CTZ, popcnt: OP_I32_POPCNT }
              : { clz: OP_I64_CLZ, ctz: OP_I64_CTZ, popcnt: OP_I64_POPCNT };
          pushSrc();
          w.byte(op[instr.op] ?? OP_UNREACHABLE);
          this.endDst(instr, dst);
        } else {
          // Float intrinsic (sqrt/abs/floor/ceil/trunc/nearest): exactly one
          // wasm instruction, pinned to the wasm spec's semantics — f64.sqrt
          // is correctly rounded; abs flips only the sign bit (abs(-0) = +0);
          // floor/ceil/trunc keep signed zeros; nearest is round-half-to-even
          // (2.5 -> 2, -0.5 -> -0), never JavaScript's Math.round.
          const op: Record<string, number> =
            instr.wasm === "f32"
              ? { sqrt: OP_F32_SQRT, abs: OP_F32_ABS, floor: OP_F32_FLOOR, ceil: OP_F32_CEIL, trunc: OP_F32_TRUNC, nearest: OP_F32_NEAREST }
              : { sqrt: OP_F64_SQRT, abs: OP_F64_ABS, floor: OP_F64_FLOOR, ceil: OP_F64_CEIL, trunc: OP_F64_TRUNC, nearest: OP_F64_NEAREST };
          pushSrc();
          w.byte(op[instr.op] ?? OP_UNREACHABLE);
          this.endDst(instr, dst);
        }
        return;
      }

      case "convertInt": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        this.pushOperand(instr, instr.src, false);
        // i32 count widened for an i64 shift, or i64 count wrapped for an
        // i32/byte shift; both keep the low bits the shift count uses.
        w.byte(instr.to === "i64" ? OP_I64_EXTEND_I32_U : OP_I32_WRAP_I64);
        this.endDst(instr, dst);
        return;
      }

      case "simdSplat": {
        // One scalar broadcast into all four lanes (0xFD 17/19).
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        this.pushOperand(instr, instr.src, false);
        this.usesV128 = true;
        w.byte(OP_PREFIX_0FD).u32(instr.lanes === "f32x4" ? SUB_F32X4_SPLAT : SUB_I32X4_SPLAT);
        this.endDst(instr, dst);
        return;
      }

      case "simdExtractLane": {
        // One lane read as a scalar; the lane index rides the instruction
        // (0xFD 27/31 + lane byte). The checker pinned it to 0..3.
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        this.pushOperand(instr, instr.src, false);
        this.usesV128 = true;
        w
          .byte(OP_PREFIX_0FD)
          .u32(instr.lanes === "f32x4" ? SUB_F32X4_EXTRACT_LANE : SUB_I32X4_EXTRACT_LANE)
          .u32(instr.lane);
        this.endDst(instr, dst);
        return;
      }

      case "simdReplaceLane": {
        // dst = src with one lane overwritten by a scalar (0xFD 28/32 + lane).
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        const value = this.wIdx(instr.value);
        if (dst === undefined || src === undefined || value === undefined) return;
        this.pushOperand(instr, instr.src, false);
        this.pushOperand(instr, instr.value, true);
        this.usesV128 = true;
        w
          .byte(OP_PREFIX_0FD)
          .u32(instr.lanes === "f32x4" ? SUB_F32X4_REPLACE_LANE : SUB_I32X4_REPLACE_LANE)
          .u32(instr.lane);
        this.endDst(instr, dst);
        return;
      }

      case "convert": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        const from = instr.from.kind === "prim" ? instr.from.name : undefined;
        const to = instr.to.kind === "prim" ? instr.to.name : undefined;
        this.pushOperand(instr, instr.src, false);
        // `saturated` paths write `dst` themselves (the float->byte clamp needs
        // it as scratch); every other path falls through to the final store.
        let saturated = false;
        switch (from) {
          case "i32":
            if (to === "i64") {
              // The sign-fix fold (zeroExt): sext + conditional 2^32 add IS
              // the zero extension — the branchless spelling.
              w.byte(this.plan.zeroExt.has(instr) ? OP_I64_EXTEND_I32_U : OP_I64_EXTEND_I32_S);
            } else if (to === "f32") {
              w.byte(OP_F32_CONVERT_I32_S); // f32.convert_i32_s
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_S); // f64.convert_i32_s
            } else if (to === "byte") {
              // The low 8 bits are already exact when the operand is a plain
              // `x & 255` (plan.maskFold): the second mask is the identity.
              if (!this.plan.maskFold.has(instr)) {
                mask8(w);
              }
            } else if (to === "i8") {
              // Wrap into the signed 8-bit reading: the low byte's bit
              // pattern, sign-extended.
              reduce8Signed(w);
            } else if (to === "i16") {
              reduce16Signed(w);
            } else if (to === "u16") {
              mask16(w);
            } else if (to === "u64") {
              // The 32-bit sign-extended into the 64-bit word: i32 -1 as u64
              // is all ones (the value's two's-complement pattern IS the u64
              // value); the explicit crossing the widening lattice refuses
              // implicitly.
              w.byte(OP_I64_EXTEND_I32_S);
            }
            // i32 -> u32 needs no opcode: the cast is the bit-pattern wrap the
            // word already carries, and the type row says to read it unsigned.
            break;
          case "i64":
            if (to === "i32") {
              w.byte(OP_I32_WRAP_I64); // i32.wrap_i64
            } else if (to === "f32") {
              w.byte(OP_F32_CONVERT_I64_S); // f32.convert_i64_s
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I64_S); // f64.convert_i64_s
            } else if (to === "byte") {
              // Wrap to i32 first, then mask: the value is an integer, so the
              // low 8 bits of the wrapped value are exactly the byte value.
              w.byte(OP_I32_WRAP_I64);
              mask8(w);
            } else if (to === "i8") {
              w.byte(OP_I32_WRAP_I64);
              reduce8Signed(w);
            } else if (to === "i16") {
              w.byte(OP_I32_WRAP_I64);
              reduce16Signed(w);
            } else if (to === "u16") {
              w.byte(OP_I32_WRAP_I64);
              mask16(w);
            } else if (to === "u32") {
              // Same wrap: the low 32 bits ARE the u32 value.
              w.byte(OP_I32_WRAP_I64);
            }
            // i64 -> u64 needs no opcode: the same bits, read unsigned — the
            // explicit crossing the widening lattice refuses implicitly.
            break;
          case "f32":
            if (to === "f64") {
              w.byte(OP_F64_PROMOTE_F32); // f64.promote_f32
            } else if (to === "i32") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
            } else if (to === "i64") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I64_TRUNC_SAT_F32_S);
            } else if (to === "u32") {
              // The UNSIGNED saturating truncation: 0..4294967295, NaN -> 0.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_U);
            } else if (to === "u64") {
              // The UNSIGNED saturating truncation into the 64-bit word:
              // 0..2^64-1, NaN -> 0.
              w.byte(OP_PREFIX_0FC).u32(SUB_I64_TRUNC_SAT_F32_U);
            } else if (to === "i8") {
              // Saturate FIRST into -128..127 (the byte clamp law, one row
              // per narrow domain); wrap-then-extend would alias the wrapped
              // bits: 300.9 would become 44, not 127.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
              clampI32To(w, dst, -128, 127);
              saturated = true;
            } else if (to === "i16") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
              clampI32To(w, dst, -32768, 32767);
              saturated = true;
            } else if (to === "u16") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
              clampI32To(w, dst, 0, 65535);
              saturated = true;
            } else if (to === "byte") {
              // Saturate FIRST into 0..255: trunc_sat to i32 (NaN -> 0, values
              // clamped at the i32 bounds), then clamp to 0..255. Masking after
              // a plain wrap instead would alias the wrapped bits: 300.9 would
              // become 44, not 255. The clamp must see the untruncated value.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F32_S);
              clamp0To255(w, dst);
              saturated = true;
            }
            break;
          case "f64":
            if (to === "f32") {
              w.byte(OP_F32_DEMOTE_F64); // f32.demote_f64
            } else if (to === "i32") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
            } else if (to === "i64") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I64_TRUNC_SAT_F64_S);
            } else if (to === "u32") {
              // The UNSIGNED saturating truncation: 0..4294967295, NaN -> 0.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_U);
            } else if (to === "u64") {
              // The UNSIGNED saturating truncation into the 64-bit word:
              // 0..2^64-1, NaN -> 0.
              w.byte(OP_PREFIX_0FC).u32(SUB_I64_TRUNC_SAT_F64_U);
            } else if (to === "i8") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
              clampI32To(w, dst, -128, 127);
              saturated = true;
            } else if (to === "i16") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
              clampI32To(w, dst, -32768, 32767);
              saturated = true;
            } else if (to === "u16") {
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
              clampI32To(w, dst, 0, 65535);
              saturated = true;
            } else if (to === "byte") {
              // Same saturation-first rule as f32 -> byte: wrap-then-mask would
              // turn 300.9 into 44 instead of 255.
              w.byte(OP_PREFIX_0FC).u32(SUB_I32_TRUNC_SAT_F64_S);
              clamp0To255(w, dst);
              saturated = true;
            }
            break;
          case "byte":
            if (to === "i64" || to === "u64") {
              // byte is unsigned 0..255, so zero-extend (into i64, or into
              // the u64 word typed for the unsigned reading).
              w.byte(OP_I64_EXTEND_I32_U); // i64.extend_i32_u
            } else if (to === "f32") {
              // The UNSIGNED conversion: byte 255 is 255.0, never -1.0.
              w.byte(OP_F32_CONVERT_I32_U); // f32.convert_i32_u
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_U); // f64.convert_i32_u
            }
            // byte -> i32 and byte -> char need no opcode: the i32 already
            // holds the zero-extended value / the Latin-1 code point.
            // byte -> u32/u16/i16 are the same identities: the word already
            // holds the zero-extended value, now typed for the target's law.
            else if (to === "i8") {
              // byte 255 as i8 wraps to -1: the low byte read signed.
              reduce8Signed(w);
            }
            break;
          case "u32":
            if (to === "i64" || to === "u64") {
              // u32 is unsigned 0..2^32-1, so ZERO-extend into i64 (or into
              // the u64 word): the value 4294967295 widens to 4294967295,
              // never the signed -1. (The same extend_u instruction
              // byte -> i64 rides.)
              w.byte(OP_I64_EXTEND_I32_U); // i64.extend_i32_u
            } else if (to === "f32") {
              // The UNSIGNED conversion: an all-ones word is 4294967295.0.
              w.byte(OP_F32_CONVERT_I32_U); // f32.convert_i32_u
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_U); // f64.convert_i32_u
            }
            // u32 -> i32 needs no opcode: the same bits, read signed — the
            // explicit crossing the widening lattice refuses implicitly.
            // u32 -> u16/i8/i16 reduce the word to the narrow's width.
            else if (to === "byte") {
              mask8(w);
            } else if (to === "u16") {
              mask16(w);
            } else if (to === "i8") {
              reduce8Signed(w);
            } else if (to === "i16") {
              reduce16Signed(w);
            }
            break;
          case "u16":
            if (to === "i64" || to === "u64") {
              // u16 is unsigned 0..65535: zero-extend into i64 (or the u64
              // word).
              w.byte(OP_I64_EXTEND_I32_U);
            } else if (to === "f32") {
              w.byte(OP_F32_CONVERT_I32_U); // the unsigned read
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_U);
            } else if (to === "byte") {
              mask8(w);
            } else if (to === "i8") {
              reduce8Signed(w);
            } else if (to === "i16") {
              // u16 40000 as i16 wraps to -25536: the low 16 bits read signed.
              reduce16Signed(w);
            }
            // u16 -> i32/u32 are identities: the word already holds the value.
            break;
          case "i8":
          case "i16": {
            const narrowBits = from === "i8" ? 8 : 16;
            if (to === "i64" || to === "u64") {
              // The signed narrow SIGN-extends into i64 (i8 -1 is i64 -1) —
              // and into the u64 word, whose unsigned reading of the same
              // bits is the two's-complement value (i8 -1 as u64 is 2^64-1).
              w.byte(OP_I64_EXTEND_I32_S);
            } else if (to === "f32") {
              // The SIGNED read: i8 -1 is -1.0, never 255.0.
              w.byte(OP_F32_CONVERT_I32_S);
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I32_S);
            } else if (to === "byte" || to === "u16" || to === "u32") {
              // The unsigned target reads the low bits' pattern: i8 -1 as
              // byte is 255, as u16 is 65535, as u32 the identity (the word
              // already carries the two's-complement pattern).
              if (to === "byte") mask8(w);
              else if (to === "u16" && narrowBits === 8) mask16(w);
              // i8 -> u32 and i16 -> u32 are identities (the bit pattern IS
              // the u32 value); i16 -> u16 masks to 16 bits.
              else if (to === "u16" && narrowBits === 16) mask16(w);
            } else if (to === "i8" && narrowBits === 16) {
              reduce8Signed(w);
            } else if (to === "i16" && narrowBits === 8) {
              reduce16Signed(w);
            }
            // i8 -> i16/i32 and i16 -> i32 are identities: the canonical
            // sign-extended word already holds the value.
            break;
          }
          case "u64":
            if (to === "i32" || to === "u32") {
              // The wrap: the low 32 bits ARE the i32/u32 value.
              w.byte(OP_I32_WRAP_I64);
            } else if (to === "f32") {
              // The UNSIGNED read: an all-ones u64 is 18446744073709551615.0,
              // never -1.0.
              w.byte(OP_F32_CONVERT_I64_U); // f32.convert_i64_u
            } else if (to === "f64") {
              w.byte(OP_F64_CONVERT_I64_U); // f64.convert_i64_u
            } else if (to === "byte") {
              w.byte(OP_I32_WRAP_I64);
              mask8(w);
            } else if (to === "u16") {
              w.byte(OP_I32_WRAP_I64);
              mask16(w);
            } else if (to === "i8") {
              w.byte(OP_I32_WRAP_I64);
              reduce8Signed(w);
            } else if (to === "i16") {
              w.byte(OP_I32_WRAP_I64);
              reduce16Signed(w);
            }
            // u64 -> i64 needs no opcode: the same bits, read signed — the
            // explicit crossing the widening lattice refuses implicitly.
            break;
          case "char":
            if (to === "byte") {
              mask8(w); // low 8 bits of the scalar value
            }
            // char -> i32 is the identity: the i32 holds the scalar value.
            break;
        }
        // Identity casts (i32 as i32, byte as i32, char as i32, ...) move the
        // value unchanged; rejected pairs never reach the emitter.
        if (!saturated) {
          this.endDst(instr, dst);
        }
        return;
      }

      case "reinterpret": {
        const dst = this.wIdx(instr.dst);
        const src = this.wIdx(instr.src);
        if (dst === undefined || src === undefined) return;
        this.pushOperand(instr, instr.src, false);
        // `instr.wasm` is the SOURCE type; the result is its reinterpretation
        // twin: f64 <-> i64 and f32 <-> i32, no bits touched.
        switch (instr.wasm) {
          case "f64":
            w.byte(OP_I64_REINTERPRET_F64); // i64.reinterpret_f64
            break;
          case "i64":
            w.byte(OP_F64_REINTERPRET_I64); // f64.reinterpret_i64
            break;
          case "f32":
            w.byte(OP_I32_REINTERPRET_F32); // i32.reinterpret_f32
            break;
          case "i32":
            w.byte(OP_F32_REINTERPRET_I32); // f32.reinterpret_i32
            break;
        }
        this.endDst(instr, dst);
        return;
      }

      case "enumTag": {
        const dst = this.wIdx(instr.dst);
        const loc = this.wIdx(instr.local);
        if (dst === undefined || loc === undefined) return;
        // An INLINE enum local keeps its variant in member 0 (the group's
        // tag word): the read is one local.get — no memory, no shift.
        if (isInlineEnum(this.fn.locals[instr.local]?.type ?? { kind: "error" })) {
          w.byte(OP_LOCAL_GET).u32(loc);
          this.endDst(instr, dst);
          return;
        }
        // The boxed layout: the variant rides the type-tag word's high half
        // (packed by allocEnum) — an unsigned shift peels it back off the +8
        // word.
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_I32_LOAD).u32(2).u32(TYPE_TAG_OFFSET);
        w.byte(OP_I32_CONST).s32(16);
        w.byte(OP_I32_SHR_U);
        this.endDst(instr, dst);
        return;
      }
      case "loadField":
      case "loadPayload": {
        const dst = this.wIdx(instr.dst);
        const loc = this.wIdx(instr.local);
        if (dst === undefined || loc === undefined) return;
        // A loadPayload whose SOURCE local is an INLINE enum copies the
        // payload words out of the group's own member slots (no memory): the
        // slot's member span comes from the def's member layout, and a group
        // destination (a value-struct or nested-enum payload) receives the
        // words member-wise.
        const srcMembers = this.groupMembers(instr.local);
        if (srcMembers !== undefined && instr.k === "loadPayload") {
          const srcType = this.fn.locals[instr.local]!.type;
          const span = inlineEnumSlotSpan((srcType as EnumType).def, instr.slot);
          const dstMembers = this.groupMembers(instr.dst);
          if (dstMembers !== undefined) {
            // A whole-group payload copies member-wise; the plan never
            // defers a group destination, so the sets always run. A member
            // whose source slot was declared at the widest variant's width
            // reinterprets to its own type, the same law the scalar read
            // keeps below.
            for (let k = 0; k < dstMembers.length; k++) {
              w.byte(OP_LOCAL_GET).u32(loc + span.start + k);
              this.emitWidthCast(srcMembers[span.start + k]?.wasm ?? dstMembers[k]!.wasm, dstMembers[k]!.wasm);
              w.byte(OP_LOCAL_SET).u32(dst + k);
            }
            return;
          }
          // A scalar payload: the word pushes (or rides the plan's deferred
          // set into the consumer, the same shape the boxed load keeps).
          // The slot's declared width is the WIDEST variant's member; a
          // narrower variant's read of a differently-typed word reinterprets
          // (the Err payload's tag word sits where the Ok payload's f32 was
          // laid out — same bytes, this read's own type).
          const srcWasm = srcMembers[span.start]?.wasm ?? instr.wasm;
          w.byte(OP_LOCAL_GET).u32(loc + span.start);
          this.emitWidthCast(srcWasm, instr.wasm);
          this.endDst(instr, dst);
          return;
        }
        // A value-struct FIELD of a heap object loads member-wise: member k
        // reads memory at (offset + m.offset) into the destination group's
        // own slot k. No RC traffic — the members are scalars. An inline
        // ENUM field of a heap object rides the same branch (its group
        // destination spans the tag word plus the payload words).
        const dstMembers = this.groupMembers(instr.dst);
        if (dstMembers !== undefined) {
          for (let k = 0; k < dstMembers.length; k++) {
            const ld = loadOp(dstMembers[k]!.wasm);
            w.byte(OP_LOCAL_GET).u32(loc);
            w.byte(ld.op).u32(ld.align).u32(instr.offset + dstMembers[k]!.offset);
            w.byte(OP_LOCAL_SET).u32(dst + k);
          }
          return;
        }
        const ld = loadOp(instr.wasm);
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(ld.op).u32(ld.align).u32(instr.offset);
        this.endDst(instr, dst);
        return;
      }

      case "storeField": {
        const loc = this.wIdx(instr.local);
        const src = this.wIdx(instr.src);
        if (loc === undefined || src === undefined) return;
        // A value-struct FIELD stores member-wise: the source group's slot k
        // writes memory at (offset + m.offset) — the same offsets the
        // layout laid the members inline at.
        const srcMembers = this.groupMembers(instr.src);
        if (srcMembers !== undefined) {
          for (let k = 0; k < srcMembers.length; k++) {
            const st = storeOp(srcMembers[k]!.wasm);
            w.byte(OP_LOCAL_GET).u32(loc);
            w.byte(OP_LOCAL_GET).u32(src + k);
            w.byte(st.op).u32(st.align).u32(instr.offset + srcMembers[k]!.offset);
          }
          return;
        }
        const st = storeOp(instr.wasm);
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_LOCAL_GET).u32(src);
        w.byte(st.op).u32(st.align).u32(instr.offset);
        this.zeroIfHeap(instr.src);
        return;
      }

      case "dropField": {
        const loc = this.wIdx(instr.local);
        if (loc === undefined) return;
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_I32_LOAD).u32(2).u32(instr.offset);
        w.byte(OP_CALL).u32(rt(instr.weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP));
        this.bumpCounters(2);
        return;
      }

      case "drop": {
        const loc = this.wIdx(instr.local);
        if (loc === undefined) return;
        const weak = isWeak(this.fn.locals[instr.local]!.type);
        w.byte(OP_LOCAL_GET).u32(loc);
        w.byte(OP_CALL).u32(rt(weak ? FN_RHO_WEAK_DROP : FN_RHO_DROP));
        this.bumpCounters(2);
        w.byte(OP_I32_CONST).s32(0);
        w.byte(OP_LOCAL_SET).u32(loc);
        return;
      }

      case "call": {
        const inline = this.plan.elementInline.get(instr);
        if (inline !== undefined) {
          this.emitElementAccess(instr, inline);
          return;
        }
        // The coverage build's statement boundary (`covSlot` stamp): the
        // slot's counter increment, emitted BEFORE any callee resolution —
        // a coverage-only build declares no `rho_debug.step` extern at all,
        // so the stamped call's name has no index to find and the stamp is
        // the whole instruction. When the step hook rides the same build
        // (`debugStep` stamp too), the increment lands first and the
        // spill-and-call expansion below follows it.
        if (instr.covSlot !== undefined && covEmitBase >= 0) {
          this.bumpCoverage(instr.covSlot);
          if (instr.debugStep === undefined || debugStepEmit === undefined) return;
        }
        const calleeIdx = this.funcIndices.get(instr.func);
        if (calleeIdx === undefined) {
          // Every user function the reachability walk kept and every runtime
          // helper `collectCalled` saw has an index; a call that names neither
          // is an internal bug (a misnamed helper would emit nothing here and
          // corrupt the operand stack silently).
          throw new Error(`internal: call to '${instr.func}' has no function index`);
        }
        // The instrumented build's step hook (debugStepEmit set, the call
        // stamped with its site id): spill the site's visible locals into
        // the frame's shadow block, push the (frame, stmt) ids and make the
        // import call. The step extern carries no rho frame, so it never
        // rides the shadow-stack push below.
        if (instr.debugStep !== undefined && debugStepEmit !== undefined) {
          this.emitDebugStep(instr, calleeIdx);
          return;
        }
        // The debug build's shadow entry goes on BEFORE the arguments, and
        // only when the callee has a rho frame to pop it: a user function or
        // hoisted closure body pops on its own return paths. A runtime
        // helper reached as an IR call (a constructor, a push's grow path) or
        // an extern import has no rho return path, so it neither pushes nor
        // pops — the shadow stack holds exactly the rho frames.
        const callee = this.allFuncs?.get(instr.func);
        const calleeHasRhoFrame = callee !== undefined && callee.extern === undefined;
        if (traceEmit && calleeHasRhoFrame) {
          this.pushTraceEntry(instr.span?.start ?? 0);
        }
        // A checked access helper stages its call site's source offset for the
        // cold trap path inside the helper (which cannot know the site). Zero
        // when the lowerer carried no span, so a location is never stale.
        // The group-array helpers trap from inside their bodies exactly like
        // the checked scalar runtime family: a checked get/set/pop stages its
        // call site's source offset (an unchecked twin stages nothing).
        const groupHelper = parseGroupArrayHelper(instr.func);
        const groupTrapStaged =
          groupHelper !== undefined &&
          !groupHelper.unchecked &&
          (groupHelper.kind === "get" || groupHelper.kind === "set" || groupHelper.kind === "pop");
        if (TRAP_STAGE_FUNCS.has(instr.func) || groupTrapStaged) {
          w.byte(OP_I32_CONST).s32(instr.span?.start ?? 0);
          w.byte(OP_GLOBAL_SET).u32(GLOBAL_TRAP_OFFSET);
        }
        const foldArg = this.folds(instr).first;
        for (let i = 0; i < instr.args.length; i++) {
          const idx = this.wIdx(instr.args[i]!);
          if (idx === undefined || idx === foldArg) continue;
          // A const-at-use argument emits its constant's bytes (the planner
          // only pairs arguments whose case emits them verbatim — no
          // argConv conversion rides).
          const argUse = this.constAt(instr, instr.args[i]!);
          if (argUse !== undefined) {
            this.emitConstBytes(argUse.constInstr);
            continue;
          }
          // A value-struct argument expands to one operand per member, in
          // the member order the callee's flattened signature reads.
          const groupMembers = this.groupMembers(instr.args[i]!);
          if (groupMembers !== undefined) {
            for (let k = 0; k < groupMembers.length; k++) {
              w.byte(OP_LOCAL_GET).u32(idx + k);
            }
            continue;
          }
          w.byte(OP_LOCAL_GET).u32(idx);
          // Split or widen an i64 key local to match the callee parameter.
          switch (instr.argConv?.[i]) {
            case "lo32":
              w.byte(OP_I32_WRAP_I64);
              break;
            case "hi32":
              w.byte(OP_I64_CONST).s64(32n);
              w.byte(OP_I64_SHR_U);
              w.byte(OP_I32_WRAP_I64);
              break;
            case "ext64":
              w.byte(OP_I64_EXTEND_I32_U);
              break;
            case "f32bits":
              // An f32 value riding a word-typed runtime helper: same 4
              // bytes, reinterpreted as i32 for the call.
              w.byte(OP_I32_REINTERPRET_F32);
              break;
          }
        }
        // Ownership of heap args transfers to callee: clear caller temp slots.
        // A borrowed receiver stays with the caller — clearing it would sever
        // the local's own reference, so it is skipped. A fully borrowed call
        // (`borrowArgs`) reads every operand without taking any, so none of
        // its slots clears either.
        if (instr.borrowArgs !== true) {
          for (let i = instr.borrowRecv === true ? 1 : 0; i < instr.args.length; i++) {
            this.zeroIfHeap(instr.args[i]!);
          }
        }
        w.byte(OP_CALL).u32(calleeIdx);
        // A call to an allocating runtime helper (rho_array_push's growth,
        // a map insert's slot, a constructor) is an allocation this
        // function's code caused: the counter records it at the call site.
        // A user callee's internal allocations count in the callee's own
        // row, never twice.
        if (this.counters !== undefined && this.counters.allocating.has(calleeIdx)) {
          this.bumpCounters(0);
        }
        // A value-struct result collects member-wise: the call answers N wasm
        // values laid on the operand stack FIRST member at the BOTTOM (the
        // flattened order the callee's signature spelled), so the sets pop
        // from the top — the LAST member's slot first, member 0's last. The
        // zero-RC collect, the mirror of the return path that pushed member
        // 0 first. The plan never defers a group destination, so the sets
        // always run.
        const dstMembers = instr.dst !== undefined ? this.groupMembers(instr.dst) : undefined;
        if (dstMembers !== undefined) {
          const dst = this.wIdx(instr.dst!);
          if (dst !== undefined) {
            for (let k = dstMembers.length - 1; k >= 0; k--) {
              // The call's resultConv reinterprets the LAST result before it
              // lands (an f32 value riding a word-typed runtime answer — the
              // inline Option flavors' bitsf32 collect).
              if (instr.resultConv === "bitsf32" && k === dstMembers.length - 1) {
                w.byte(OP_F32_REINTERPRET_I32);
              }
              w.byte(OP_LOCAL_SET).u32(dst + k);
            }
          } else if (dstMembers.length > 0) {
            for (let k = 0; k < dstMembers.length; k++) {
              w.byte(OP_DROP);
            }
          }
          return;
        }
        if (instr.dst !== undefined) {
          const dst = this.wIdx(instr.dst);
          if (dst !== undefined) {
            if (instr.resultConv === "bitsf32") {
              // A word-typed runtime helper handing back f32 bits: the value
              // reinterprets to f32 before it lands in the f32-typed temp.
              w.byte(OP_F32_REINTERPRET_I32);
            }
            if (this.isRichExternResult(instr.func)) {
              // A rich extern result enters the module OWNED (the host
              // allocated it through rho_abi_alloc at strong RC 1 — see
              // wasm/abiwrappers.ts), and 0 is the one value no object can
              // occupy: the host's allocation-failure report. Store the
              // pointer (a tee when the planner folded this set into a
              // consuming push — the stack keeps the value either way),
              // re-read it, and branch to the cold path on zero; the cold
              // path fills the trap record with kind 6 and the call site's
              // own offset (the lowerer carried the span). A scalar result
              // of 0 is an ordinary value and never checked.
              if (this.plan.deferSet.has(instr)) {
                w.byte(OP_LOCAL_TEE).u32(dst);
              } else {
                w.byte(OP_LOCAL_SET).u32(dst);
              }
              w.byte(OP_LOCAL_GET).u32(dst);
              w.byte(OP_I32_EQZ);
              w.byte(OP_IF).byte(BLOCK_VOID);
              w.byte(OP_I32_CONST).s32(TRAP_KIND_EXTERN);
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_I32_CONST).s32(instr.span?.start ?? 0);
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_I32_CONST).s32(0);
              w.byte(OP_CALL).u32(rt(FN_RHO_TRAP));
              w.byte(OP_END);
            } else {
              this.endDst(instr, dst);
            }
          }
        } else {
          // If callee returned values that caller ignored, drop them from
          // the stack — one per flattened result (1 or 0 for every runtime
          // helper, extern and scalar callee; N only for a discarded
          // value-struct result).
          const slots = this.calleeResultSlots(instr.func);
          for (let k = 0; k < slots; k++) {
            w.byte(OP_DROP);
          }
        }
        return;
      }

      case "allocClosure": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        w.byte(OP_I32_CONST).s32(instr.size);
        w.byte(OP_I32_CONST).s32(instr.typeId);
        emitAllocSiteArg(w, instr.site ?? 0);
        w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
        this.bumpCounters(0);
        w.byte(OP_LOCAL_SET).u32(dst);
        // Funcref-table slot of the hoisted body at +12 (renumbered when the
        // reachability pass compacted the table).
        w.byte(OP_LOCAL_GET).u32(dst);
        w.byte(OP_I32_CONST).s32(this.slotRemap?.get(instr.fnSlot) ?? instr.fnSlot);
        w.byte(OP_I32_STORE).u32(2).u32(CLOSURE_FN_SLOT_OFFSET);
        for (const capture of instr.captures) {
          const src = this.wIdx(capture.src);
          if (src === undefined) continue;
          const st = storeOp(capture.wasm);
          w.byte(OP_LOCAL_GET).u32(dst);
          w.byte(OP_LOCAL_GET).u32(src);
          w.byte(st.op).u32(st.align).u32(capture.offset);
          this.zeroIfHeap(capture.src);
        }
        return;
      }

      case "allocDyn": {
        const dst = this.wIdx(instr.dst);
        if (dst === undefined) return;
        // rho_alloc(size, typeId): the same closure-object shape; the type tag
        // routes rho_drop at the payload (a single capture slot at +16).
        w.byte(OP_I32_CONST).s32(instr.size);
        w.byte(OP_I32_CONST).s32(instr.typeId);
        emitAllocSiteArg(w, instr.site ?? 0);
        w.byte(OP_CALL).u32(rt(FN_RHO_ALLOC));
        this.bumpCounters(0);
        w.byte(OP_LOCAL_SET).u32(dst);
        // Vtable base at +12 (renumbered when the reachability pass compacted
        // the table): the first of vtableCount consecutive trait-method slots.
        w.byte(OP_LOCAL_GET).u32(dst);
        w.byte(OP_I32_CONST).s32(this.slotRemap?.get(instr.vtableSlot) ?? instr.vtableSlot);
        w.byte(OP_I32_STORE).u32(2).u32(CLOSURE_FN_SLOT_OFFSET);
        // Payload pointer at +16: a strong reference, consumed here.
        const src = this.wIdx(instr.payload);
        if (src !== undefined) {
          const st = storeOp(instr.payloadWasm);
          w.byte(OP_LOCAL_GET).u32(dst);
          w.byte(OP_LOCAL_GET).u32(src);
          w.byte(st.op).u32(st.align).u32(instr.payloadOffset);
          this.zeroIfHeap(instr.payload);
        }
        return;
      }

      case "callIndirect": {
        const callee = this.wIdx(instr.callee);
        const slot = this.wIdx(instr.slot);
        if (callee === undefined || slot === undefined) return;
        // The debug build's shadow entry rides an indirect call too: the
        // dispatch target is only known at run time, but the frame the entry
        // describes (this function, at this call site) is not. The callee —
        // always a rho function (a hoisted closure body or a fn-reference
        // thunk) — pops the entry on its own return paths.
        if (traceEmit) {
          this.pushTraceEntry(instr.span?.start ?? 0);
        }
        // The static signature (env first) selects the type index; it was
        // interned during the pre-pass before the type section was written.
        // A value-struct result's flattened member widths ride `retWasmList`
        // (the lowerer recorded them); every scalar result keeps the
        // single-width shape.
        const params = [ValType.I32, ...instr.paramWasm.map((t) => valTypeByte(t))];
        const results = instr.retWasmList !== undefined
          ? instr.retWasmList.map((t) => valTypeByte(t))
          : instr.retWasm === "none"
            ? []
            : [valTypeByte(instr.retWasm)];
        const typeIdx = this.types.intern(params, results);
        // Stack shape: [env, args..., tableSlot]. call_indirect pops the
        // element index on top, then the arguments, then the env parameter.
        w.byte(OP_LOCAL_GET).u32(callee);
        this.zeroIfHeap(instr.callee);
        for (const arg of instr.args) {
          const idx = this.wIdx(arg);
          if (idx === undefined) continue;
          // Value-struct arguments expand member-wise, matching the
          // flattened `paramWasm` the lowerer recorded for the signature.
          const members = this.groupMembers(arg);
          if (members !== undefined) {
            for (let k = 0; k < members.length; k++) {
              w.byte(OP_LOCAL_GET).u32(idx + k);
            }
            continue;
          }
          w.byte(OP_LOCAL_GET).u32(idx);
        }
        for (const arg of instr.args) {
          this.zeroIfHeap(arg);
        }
        w.byte(OP_LOCAL_GET).u32(slot);
        w.byte(OP_CALL_INDIRECT).u32(typeIdx).byte(0x00); // table 0
        // The answers collect member-wise into a value-struct destination —
        // popping from the operand-stack top, so the LAST member's slot
        // writes first (the mirror of the return path that pushed member 0
        // first, which put it at the stack bottom). A scalar destination
        // takes its one value; a discarded result drops exactly as many
        // operands as the signature answered.
        if (instr.dst !== undefined) {
          const dstMembers = this.groupMembers(instr.dst);
          const dst = this.wIdx(instr.dst);
          if (dst !== undefined && dstMembers !== undefined) {
            for (let k = dstMembers.length - 1; k >= 0; k--) {
              w.byte(OP_LOCAL_SET).u32(dst + k);
            }
          } else if (dst !== undefined) {
            w.byte(OP_LOCAL_SET).u32(dst);
          } else if (results.length > 0) {
            for (let k = 0; k < results.length; k++) {
              w.byte(OP_DROP);
            }
          }
        } else if (results.length > 0) {
          for (let k = 0; k < results.length; k++) {
            w.byte(OP_DROP);
          }
        }
        return;
      }

      // `if` and `while` are emitted by emitList's work stack (see there).

      case "return": {
        if (this.fn.wasmRet !== "none" && instr.src !== undefined) {
          const src = this.wIdx(instr.src);
          if (src !== undefined) {
            // A value-struct return pushes one operand per group member, in
            // the flattened order the signature's result list spells — the
            // multi-value return path, zero RC ops (the group is unboxed
            // locals; nothing here touches a heap slot). The plan never
            // folds a group operand, so the plain gets is the whole story.
            const members = this.groupMembers(instr.src);
            if (members !== undefined) {
              for (let k = 0; k < members.length; k++) {
                w.byte(OP_LOCAL_GET).u32(src + k);
              }
            } else {
              this.pushOperand(instr, instr.src, false);
              this.zeroIfHeap(instr.src);
            }
          }
        }
        if (stackEmit.on) {
          // Every return path discharges the frame its prologue charged. (The
          // inliner's rewritten early returns — storeLocal + leaveBlock —
          // never reach here: an inlined body runs inside the caller's one
          // frame, which is exactly the frame the counter charged for.)
          this.popStackBytes();
        }
        if (traceEmit) {
          // Every return path pops the shadow entry this invocation's call
          // pushed — the same pairing law the discharge above follows, and
          // the same inliner note: an inlined body never returns here, so
          // its frame's entry belongs to the outer call that inlined past.
          this.popTraceEntry();
        }
        w.byte(OP_RETURN);
        return;
      }

      case "brk": {
        const top = this.loops[this.loops.length - 1];
        if (top !== undefined) {
          w.byte(OP_BR).u32(this.depth - top.breakDepth);
        }
        return;
      }

      case "continue": {
        const top = this.loops[this.loops.length - 1];
        if (top !== undefined) {
          w.byte(OP_BR).u32(this.depth - top.continueDepth);
        }
        return;
      }

      case "leaveBlock": {
        // The inlined callee's early return: branch to the nearest enclosing
        // `blockScope` region (always present — only the inliner pairs these).
        const top = this.scopes[this.scopes.length - 1];
        if (top !== undefined) {
          w.byte(OP_BR).u32(this.depth - top);
        }
        return;
      }

      case "unreachable": {
        w.byte(OP_UNREACHABLE);
        return;
      }
    }
  }

  /** `local.get` — every inline sequence leans on it. */
  private g(i: number): void {
    this.w.byte(OP_LOCAL_GET).u32(i);
  }

  /**
   * Emit an element-access call site in place. Every path mirrors the runtime
   * body it replaces instruction for instruction (address arithmetic, load or
   * store width, dup and drop order); only the function call disappears. The
   * deferred-set form leaves the loaded value on the operand stack for the
   * next instruction, per the cleanup plan. The index is read first, so a
   * deferred index local lands at the bottom of the sequence's operand frame,
   * where `i32.mul` / `i32.add` pop it as their left side — both commutative,
   * so the order stays bit-exact.
   */
  private emitElementAccess(instr: Extract<IrInstr, { k: "call" }>, inline: InlineAccess): void {
    const w = this.w;
    const shape = inline.shape;
    const slot =
      shape.kind === "get" || shape.kind === "set" || shape.kind === "push"
        ? SLOT_OF[shape.slot]
        : undefined;
    const fail = (what: string): never => {
      throw new Error(`internal: element-access call '${instr.func}' has no wasm ${what} local`);
    };
    const recv = this.wIdx(instr.args[0]!) ?? fail("receiver");
    const idx = shape.kind === "len" ? 0 : this.wIdx(instr.args[1]!) ?? fail("index");
    // Hoisted loop-invariant operands when the enclosing loop qualified: the
    // length local feeds the check (and the trap record), the pointer local
    // replaces the per-access header load in the address. Falling back to
    // the receiver-header reads is semantically identical, only slower.
    const lenL = inline.hoistedLen !== undefined ? this.wIdx(inline.hoistedLen) : undefined;
    const ptrL = inline.hoistedPtr !== undefined ? this.wIdx(inline.hoistedPtr) : undefined;
    const addrL = inline.addrLocal !== undefined ? this.wIdx(inline.addrLocal) : undefined;
    if (inline.checked) {
      // The bounds check runs before anything else the site does: the cold
      // path reports the index, the length, and this site's source offset
      // (span start in the source the compiler was given; 0 when the lowerer
      // had no span) through __rho_trap, then traps. A strength-reduced site
      // keeps this check (and its index operand) unchanged — only the address
      // arithmetic below is replaced by the register.
      emitBoundsCheck(w, idx, recv, instr.span?.start ?? 0, lenL);
    }
    const dst = instr.dst === undefined ? undefined : this.wIdx(instr.dst) ?? fail("result");
    const owned = instr.borrowRecv !== true;
    const defer = instr.dst !== undefined && this.plan.deferSet.has(instr);
    const skipIdx = addrL !== undefined && !inline.checked ? false : this.folds(instr).first === idx;
    const tail = (): void => {
      if (owned) {
        this.g(recv);
        w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
        this.bumpCounters(2);
        this.zeroIfHeap(instr.args[0]!);
      }
    };
    const deferOrSet = (): void => {
      if (dst !== undefined && !defer) w.byte(OP_LOCAL_SET).u32(dst);
    };
    // SIMD window shapes share the scalar prologue (receiver, index, hoisted
    // operands, check) and carry their own window-width check and move.
    if (shape.kind === "loadV" || shape.kind === "storeV") {
      if (inline.checked) {
        emitWindowBoundsCheck(w, idx, recv, instr.span?.start ?? 0, SIMD_WINDOW_OF[shape.lanes][shape.over], lenL);
      }
      // Address: data + idx * slotWidth — arrays scale by the 4-byte element,
      // bytes by 1. A strength-reduced register replaces the arithmetic; the
      // static constant-index fold (addrNoIdx) does the same, with the memarg
      // offset carrying the element.
      const simdAddr = (): void => {
        if (addrL !== undefined) {
          this.g(addrL);
          return;
        }
        if (inline.addrNoIdx === true) {
          if (ptrL !== undefined) {
            this.g(ptrL);
          } else {
            this.g(recv);
            w.byte(OP_I32_LOAD).u32(2).u32(20);
          }
          return;
        }
        if (!skipIdx) {
          const idxUse = this.constAt(instr, instr.args[1]!);
          if (idxUse !== undefined) this.emitConstBytes(idxUse.constInstr);
          else this.g(idx);
        }
        if (shape.over === "array") {
          w.byte(OP_I32_CONST).s32(4);
          w.byte(OP_I32_MUL);
        }
        if (ptrL !== undefined) {
          this.g(ptrL);
        } else {
          this.g(recv);
          w.byte(OP_I32_LOAD).u32(2).u32(20);
        }
        w.byte(OP_I32_ADD);
      };
      if (shape.kind === "loadV") {
        simdAddr();
        // memarg: arrays hint 4-byte alignment (the element stride), bytes
        // hint 1 (the byte index is arbitrary); the offset field stays 0.
        this.usesV128 = true;
        w.byte(OP_PREFIX_0FD).u32(SUB_V128_LOAD).u32(shape.over === "array" ? 2 : 0).u32((instr.addrOffset ?? 0) >>> 0);
        if (dst !== undefined && !defer) w.byte(OP_LOCAL_SET).u32(dst);
      } else {
        const value = this.wIdx(instr.args[2]!) ?? fail("value");
        simdAddr();
        this.g(value);
        this.usesV128 = true;
        w.byte(OP_PREFIX_0FD).u32(SUB_V128_STORE).u32(shape.over === "array" ? 2 : 0).u32((instr.addrOffset ?? 0) >>> 0);
        // The v128 value is a pure local write: no slot zeroing, no element
        // drop (scalar window), only the receiver's owned-tail law below.
      }
      if (owned) {
        this.g(recv);
        w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
        this.bumpCounters(2);
        this.zeroIfHeap(instr.args[0]!);
      }
      return;
    }

    const addr = (): void => {
      // The strength-reduced register: one read replaces the whole chain.
      if (addrL !== undefined) {
        this.g(addrL);
        return;
      }
      // The static constant-index fold (strength.ts addrNoIdx): the pointer
      // word plus the memarg offset is the whole address, so the index operand
      // and the stride multiply drop out; the load's offset field carries the
      // element (a checked site already read the index for its check above).
      if (inline.addrNoIdx === true) {
        if (ptrL !== undefined) {
          this.g(ptrL);
        } else {
          this.g(recv);
          w.byte(OP_I32_LOAD).u32(2).u32(20);
        }
        return;
      }
      if (!skipIdx) {
        const idxUse = this.constAt(instr, instr.args[1]!);
        if (idxUse !== undefined) this.emitConstBytes(idxUse.constInstr);
        else this.g(idx);
      }
      // Byte slots are one byte wide: the index IS the offset, no scaling.
      if (slot !== undefined && slot.size !== 1) {
        w.byte(OP_I32_CONST).s32(slot.size);
        w.byte(OP_I32_MUL);
      }
      if (ptrL !== undefined) {
        this.g(ptrL);
      } else {
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(20);
      }
      w.byte(OP_I32_ADD);
    };
    switch (shape.kind) {
      case "len":
        if (lenL !== undefined) {
          this.g(lenL);
        } else {
          this.g(recv);
          w.byte(OP_I32_LOAD).u32(2).u32(12);
        }
        deferOrSet();
        tail();
        return;
      case "getBytes":
        addr();
        w.byte(OP_I32_LOAD8_U).u32(0).u32((instr.addrOffset ?? 0) >>> 0);
        deferOrSet();
        tail();
        return;
      case "setBytes": {
        // Byte slots are one byte wide and the value is an i32: `i32.store8`
        // keeps exactly its low eight bits, which is the whole write law.
        const value = this.wIdx(instr.args[2]!) ?? fail("value");
        addr();
        const byteValUse = this.constAt(instr, instr.args[2]!);
        if (byteValUse !== undefined) this.emitConstBytes(byteValUse.constInstr);
        // A repositioned value chain (plan.rideValue) re-emits here, after
        // the address push: the store pops [address, value] with the value
        // on top, which is exactly where the chain's tip lands.
        else if (this.plan.rideValue.has(instr)) for (const member of this.plan.rideValue.get(instr)!) this.emitInstr(member);
        else this.g(value);
        w.byte(OP_I32_STORE8).u32(0).u32((instr.addrOffset ?? 0) >>> 0);
        tail();
        return;
      }
      case "get": {
        addr();
        // A shared address register (strength.ts addrOffset): the static
        // delta to this site's own element rides the load's memarg offset.
        // An f32 element lives as its raw bits in the word slot: one f32.load
        // reads the same four bytes the i32.load + reinterpret pair produces,
        // with the same address, alignment and trap boundary.
        if (instr.resultConv === "bitsf32") {
          w.byte(OP_F32_LOAD).u32(2).u32((instr.addrOffset ?? 0) >>> 0);
        } else {
          emitSlotLoad(w, slot!, instr.addrOffset ?? 0);
        }
        if (inline.dup) {
          // Heap element: bump its refcount; the array keeps its own reference.
          w.byte(OP_LOCAL_SET).u32(dst!);
          this.g(dst!);
          w.byte(OP_CALL).u32(rt(FN_RHO_DUP));
          this.bumpCounters(1);
        } else {
          deferOrSet();
        }
        tail();
        return;
      }
      case "set": {
        const value = this.wIdx(instr.args[2]!) ?? fail("value");
        if (inline.flag === 1) {
          // The overwritten heap element dies before the new one lands.
          addr();
          w.byte(OP_I32_LOAD).u32(2).u32((instr.addrOffset ?? 0) >>> 0);
          w.byte(OP_CALL).u32(rt(FN_RHO_DROP));
          this.bumpCounters(2);
        }
        addr();
        const valUse = this.constAt(instr, instr.args[2]!);
        if (valUse !== undefined) this.emitConstBytes(valUse.constInstr);
        // A repositioned value chain (plan.rideValue) re-emits here, after
        // the address push: the store pops [address, value] with the value
        // on top, which is exactly where the chain's tip lands.
        else if (this.plan.rideValue.has(instr)) for (const member of this.plan.rideValue.get(instr)!) this.emitInstr(member);
        else this.g(value);
        if (instr.argConv?.[2] === "f32bits") {
          // An f32 value riding a word slot: one f32.store writes the same
          // four bytes the reinterpret + i32.store pair writes.
          w.byte(OP_F32_STORE).u32(2).u32((instr.addrOffset ?? 0) >>> 0);
        } else {
          emitSlotStore(w, slot!, instr.addrOffset ?? 0);
        }
        this.zeroIfHeap(instr.args[2]!);
        tail();
        return;
      }
      case "push": {
        // The push fast path (see PUSH_INLINE): the capacity check, the store
        // and the length bump happen here; only a FULL array pays the call
        // (the callee keeps the whole grow path). The compare mirrors
        // emitRhoArrayPushBody's `len >= cap` so the slow path fires exactly
        // when the callee would have grown. Both branches load their own
        // header words — a wasm `if` block starts with an EMPTY operand
        // frame, so nothing can be parked across it (and the value must stay
        // in its slot for either branch to read).
        const value = this.wIdx(instr.args[1]!) ?? fail("value");
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(12);
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(16);
        w.byte(OP_I32_GE_S);
        w.byte(OP_IF).byte(BLOCK_VOID);
        this.depth++;
        this.g(recv);
        this.g(value);
        if (instr.argConv?.[1] === "f32bits") {
          w.byte(OP_I32_REINTERPRET_F32);
        }
        w.byte(OP_CALL).u32(this.funcIndices.get(instr.func) ?? fail("callee"));
        // The slow path is rho_array_push: a growth allocation may happen in
        // there, and the site is where this function caused it.
        this.bumpCounters(0);
        w.byte(OP_ELSE);
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(20);
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(12);
        if (slot!.size !== 1) {
          w.byte(OP_I32_CONST).s32(slot!.size);
          w.byte(OP_I32_MUL);
        }
        w.byte(OP_I32_ADD);
        this.g(value);
        if (instr.argConv?.[1] === "f32bits") {
          // f32 element on the push fast path: one f32.store writes the same
          // four bits the reinterpret + word store pair writes. (The slow
          // path above keeps its reinterpret: the runtime callee reads the
          // value as an i32 argument.)
          w.byte(OP_F32_STORE).u32(2).u32(0);
        } else {
          emitSlotStore(w, slot!);
        }
        // The length bump: recv pushed twice — once for the load, once parked
        // under it as the store's address operand (straight-line, no control
        // flow between, so the parking validates).
        this.g(recv);
        this.g(recv);
        w.byte(OP_I32_LOAD).u32(2).u32(12);
        w.byte(OP_I32_CONST).s32(1);
        w.byte(OP_I32_ADD);
        w.byte(OP_I32_STORE).u32(2).u32(12);
        w.byte(OP_END);
        this.depth--;
        return;
      }
    }
  }

  /**
   * How many wasm values a call to `name` pushes (the flattened result
   * count): 1 or 0 for every runtime helper, extern and scalar callee, the
   * member count for a value-struct callee. The discarded-result path drops
   * exactly this many operands.
   */
  private calleeResultSlots(name: string): number {
    if (this.runtimeWithResult?.has(name)) return 1;
    // The inline-enum lookup flavors answer their real flattened count (the
    // (tag, value) pair — they are deliberately not in `runtimeWithResult`).
    const inlineDef = this.runtimeInlineEnumResults?.get(name);
    if (inlineDef !== undefined) return inlineDef;
    // The group-array helpers answer one wasm value per member (get/pop).
    const groupCount = this.runtimeGroupResults?.get(name);
    if (groupCount !== undefined) return groupCount;
    const fn = this.allFuncs?.get(name);
    if (fn === undefined) return 0;
    if (fn.extern !== undefined) return fn.wasmRet === "none" ? 0 : 1;
    return flattenWasmResults(fn.retType).length;
  }

  /**
   * Whether `name` is an extern declaration whose result is a rich boundary
   * value (string, Bytes, Array[byte]): the call sites of such an import
   * check the returned pointer for 0 — the host's allocation-failure report
   * (TRAP_KIND_EXTERN, ir.ts) — and every other extern result crosses
   * unchecked, because a scalar 0 is an ordinary value. The lowerer gives
   * even a discarded rich result a throwaway slot, so the zero-check's tee
   * always has its local.
   */
  private isRichExternResult(name: string): boolean {
    const fn = this.allFuncs?.get(name);
    if (fn === undefined || fn.extern === undefined) return false;
    const value =
      fn.retType.kind === "prim" && fn.retType.name === "unit" ? undefined : boundaryAbiValue(fn.retType);
    return value !== undefined && value.kind !== "scalar";
  }

  allFuncs: Map<string, IrFunc> | undefined;
  runtimeWithResult: ReadonlySet<string> | undefined;
  /** The inline-enum lookup helpers' flattened result counts, by name. */
  runtimeInlineEnumResults: ReadonlyMap<string, number> | undefined;
  /** The group-array helpers' flattened result counts (one per member), by name. */
  runtimeGroupResults: ReadonlyMap<string, number> | undefined;
  /** Shape key -> function index of the emitted rho_str_concat_n variants. */
  concatNArities: Map<string, number> | undefined;
  /**
   * Old funcref-table slot -> compacted slot. Set when dead code took table
   * slots with it; `allocClosure` constants rewrite through it so the surviving
   * bodies name the same hoisted bodies at their new slots.
   */
  slotRemap: Map<number, number> | undefined;

  private concatNArity(instr: Extract<IrInstr, { k: "concatN" }>): number {
    const idx = this.concatNArities?.get(concatShapeKey(concatShapeKinds(instr)));
    if (idx === undefined) {
      throw new Error(`internal: no rho_str_concat_n body for ${instr.pieces.length} pieces`);
    }
    return idx;
  }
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
const RUNTIME_DEPS: number[][] = [
  /* 0 rho_alloc */ [48], // + __rho_class_size: the bump path's class size
  /* 1 rho_dup */ [],
  /* 2 rho_drop */ [35, 36, 49], // + rho_weak_drop (7) when the module has weak slots; the walk's struct branches also call kept user drop hooks (`impl Drop`) — outside this fixed-helper model, validated against the kept-hook set after assembly
  /* 3 rho_alloc_string */ [0],
  /* 4 __rho_live_objects */ [],
  /* 5 rho_raw_alloc */ [48],
  /* 6 rho_weak_dup */ [],
  /* 7 rho_weak_drop */ [49], // its recycle push classifies through __rho_class_index
  /* 8 rho_weak_new */ [6, 2],
  /* 9 rho_weak_upgrade */ [0, 1, 7],
  /* 10 rho_str_eq */ [11, 2],
  /* 11 rho_str_eq_borrow */ [],
  /* 12 rho_str_len */ [2],
  /* 13 rho_array_new */ [0, 5],
  /* 14 rho_array_push */ [2, 5, 49], // the old buffer's realloc push classifies
  /* 15 rho_array_pop */ [2, 38], // + __rho_trap (the empty-pop bounds check)
  /* 16 rho_bytes_new */ [0, 5],
  /* 17 rho_bytes_push */ [2, 5, 49], // same realloc push law as array_push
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
  /* 82 __rho_gc_dispose_one */ [80, 81, 49], // trailer, children walk, free-list classification (+ the alloc-log remove when both features ride one build, added below)
  /* 83 rho_gc_collect */ [79, 80, 81, 82],
  /* 84 rho_abi_reset */ [80],
  /* 85 __rho_gc_child */ [78],
];

/** Does the module dispose weak-typed slots anywhere (struct fields, enum
 * variant slots, closure captures, mutable-capture cells)? The disposal walk
 * inside `rho_drop` references `rho_weak_drop` exactly then. */
function moduleHasWeakSlots(module: IrModule): boolean {
  const fieldWeak = (f: { weak?: boolean }): boolean => f.weak === true;
  for (const s of module.structs) {
    if (s.fields.some(fieldWeak)) return true;
  }
  for (const c of module.cells ?? []) {
    if (c.fields.some(fieldWeak)) return true;
  }
  for (const e of module.enums) {
    for (const v of e.variants) {
      if (v.slots.some(fieldWeak)) return true;
    }
  }
  for (const c of module.closures ?? []) {
    if (c.captures.some(fieldWeak)) return true;
  }
  return false;
}

/**
 * Whether any struct in the module carries an `impl Drop` hook (`StructDef
 * .dropFunc`). Hook modules switch two laws of the disposal walk (the dying
 * marker on the death paths, and the hook call in the struct branches); a
 * module without hooks emits the walk byte-identical to the pre-hook shape.
 * Only user structs can carry one — value structs, enums, closures and the
 * compiler's cells never do (E0221 refuses the impls).
 */
function moduleHasDropHooks(module: IrModule): boolean {
  return module.structs.some((s) => s.dropFunc !== undefined);
}

// ---------------------------------------------------------------------------
// The gc build's shape table (see the registry section above the alloc-log
// helpers for the record layout). The builder answers the table's WORDS and
// the word positions of the Drop-hook entries, so emitWasm can size the
// reservation before the reachability walk runs and patch the hook words
// (funcref-table slots) once the kept functions are numbered.
// ---------------------------------------------------------------------------

/** The builtin tags' aligned logical sizes (the trailer base offsets). */
const GC_BUILTIN_SIZE_ALIGNED: Record<number, number> = {
  [STRING_TYPE_TAG]: 0, // dynamic: align8(20 + masked capacity), read off the object
  [ARRAY_TYPE_TAG]: 24,
  [ARRAY_HEAP_TYPE_TAG]: 24,
  [BYTES_TYPE_TAG]: 24,
  [MAP_TYPE_TAG]: 40, // align8(HT_OBJ_SIZE = 36)
  [MAP_KHEAP_TYPE_TAG]: 40,
  [MAP_VHEAP_TYPE_TAG]: 40,
  [MAP_KVHEAP_TYPE_TAG]: 40,
  [SET_TYPE_TAG]: 40,
  [SET_HEAP_TYPE_TAG]: 40,
  [ARRAY_BYTE_TYPE_TAG]: 24,
};

interface GcShapeTable {
  /** The table's u32 words, little-endian order, hooks still 0. */
  words: number[];
  /** Record-start word index and type id of every record carrying a hook. */
  hookPatches: { wordIndex: number; typeId: number }[];
}

/** The strong (heap && !weak) fields of a struct-like def, as offsets. */
function gcStrongFields(def: { fields: { heap: boolean; weak?: boolean; offset: number }[] }): number[] {
  return def.fields.filter((f) => f.heap && f.weak !== true).map((f) => f.offset);
}

/** The strong (heap && !weak) payload slots of one enum variant, as offsets. */
function gcStrongSlots(variant: { slots: { heap: boolean; weak?: boolean; offset: number }[] }): number[] {
  return variant.slots.filter((s) => s.heap && s.weak !== true).map((s) => s.offset);
}

/** Build the shape table's words for `module` (see the layout above). */
function buildGcShapeTable(module: IrModule): GcShapeTable {
  const words: number[] = [];
  const hookPatches: { wordIndex: number; typeId: number }[] = [];

  // Directory first: one word per tag up to the module's highest.
  let maxTag = ARRAY_BYTE_TYPE_TAG; // the builtin band 0..10 always records
  for (const s of module.structs) maxTag = Math.max(maxTag, s.typeId);
  for (const s of module.cells ?? []) maxTag = Math.max(maxTag, s.typeId);
  for (const e of module.enums) maxTag = Math.max(maxTag, e.typeId);
  for (const c of module.closures ?? []) maxTag = Math.max(maxTag, c.typeId);
  const dirWords = maxTag + 1;
  for (let i = 0; i < dirWords; i++) words.push(0);

  const recordStarts: number[] = []; // tag -> record start (word index)
  const emitRecord = (
    tag: number,
    sizeAligned: number,
    kind: number,
    hook: boolean,
    body: number[],
  ): void => {
    recordStarts[tag] = words.length;
    words.push(sizeAligned, 0, kind);
    if (hook) hookPatches.push({ wordIndex: words.length - 2, typeId: tag });
    words.push(...body);
  };

  // Builtins: size only (their child walks are inline in __rho_gc_walk).
  for (const tag of Object.keys(GC_BUILTIN_SIZE_ALIGNED)) {
    emitRecord(Number(tag), GC_BUILTIN_SIZE_ALIGNED[Number(tag)]!, GC_KIND_BUILTIN, false, [0]);
  }
  // Structs (user and tuple), cells, closures: plain field lists. Only
  // structs can carry hooks; the record spells the slot word for either.
  for (const s of module.structs) {
    const strong = gcStrongFields(s);
    emitRecord(s.typeId, (s.size + 7) & -8, GC_KIND_PLAIN, s.dropFunc !== undefined, [strong.length, ...strong]);
  }
  for (const c of module.cells ?? []) {
    const strong = gcStrongFields(c);
    emitRecord(c.typeId, (c.size + 7) & -8, GC_KIND_PLAIN, false, [strong.length, ...strong]);
  }
  for (const c of module.closures ?? []) {
    const strong = gcStrongFields({ fields: c.captures });
    emitRecord(c.typeId, (c.size + 7) & -8, GC_KIND_PLAIN, false, [strong.length, ...strong]);
  }
  // Enums: per-variant blocks, selected by the tag word's high half.
  for (const e of module.enums) {
    const variants = e.variants.map((v) => gcStrongSlots(v));
    // words: [sizeA, hook, kind=1, v, p0..p(v-1), blocks...]
    const start = words.length;
    recordStarts[e.typeId] = start;
    words.push((e.size + 7) & -8, 0, GC_KIND_ENUM, variants.length);
    const tableIndex = words.length;
    for (let i = 0; i < variants.length; i++) words.push(0); // pointer patch below
    for (let i = 0; i < variants.length; i++) {
      words[start + tableIndex - start + i] = words.length - start; // word offset from record start
      words.push(variants[i]!.length, ...variants[i]!);
    }
  }

  // Point the directory at the records (byte addresses; the base rides the
  // body emitters as an immediate, so the words here are table-relative
  // until emitWasm adds gcShapesBase).
  for (const [tag, start] of recordStarts.entries()) {
    words[tag] = start * 4;
  }
  return { words, hookPatches };
}

/**
 * Emit a complete standard WebAssembly binary for `module`.
 */

/** One pending step of emitList's work stack. */
type EmitStep =
  /** Emit `instrs[i..]`, then pop. */
  | { kind: "list"; instrs: IrInstr[]; i: number }
  /** Emit the `else` opcode between an if's branches. */
  | { kind: "elseMark" }
  /** Close an `if` block. */
  | { kind: "endIf" }
  /** Emit an `if`-less while's condition test and conditional break; `eqz`
   *  false when the condition producer was emitted inverted (invertCmp). */
  | { kind: "condTest"; cond: number; eqz: boolean }
  /** Emit the while body's back-edge. */
  | { kind: "brCont" }
  /** Close a `while`'s loop and block. */
  | { kind: "endWhile" }
  /** Close the inliner's `blockScope` region. */
  | { kind: "endScope" };

/**
 * Every runtime helper a function calls, directly or from a nested block. A
 * call site whose plan expands in place contributes the helpers its inline
 * sequence reaches (heap-element dup, receiver or overwritten-element drop)
 * instead of the element-access helper itself — the helper then stays out of
 * the module unless some other site still calls it.
 */
function collectCalled(instrs: IrInstr[], called: Set<string>, elementInline?: Map<IrInstr, InlineAccess>): void {
  // Explicit stack: lowered match arms nest one `if` per arm, so a recursive
  // walk would overflow the compiler stack on very large matches.
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "call") {
        const inline = elementInline?.get(instr);
        if (inline !== undefined) {
          if (inline.dup) called.add("rho_dup");
          if (inline.drop) called.add("rho_drop");
          // A checked inlined site carries its own compare-and-trap path.
          if (inline.checked) called.add("__rho_trap");
          // The push fast path keeps the runtime call for its grow path.
          if (inline.shape.kind === "push") called.add(instr.func);
        } else {
          called.add(instr.func);
        }
      } else if (instr.k === "if") {
        stack.push(instr.else, instr.then);
      } else if (instr.k === "while") {
        stack.push(instr.body, instr.condInstrs);
      } else if (instr.k === "blockScope") {
        stack.push(instr.body);
      }
    }
  }
}

/**
 * Intern the wasm signature of every call_indirect in the function (env
 * parameter first). Must run before the type section payload is serialized.
 */
function collectIndirectSigs(instrs: IrInstr[], types: TypeTable): void {
  // Explicit stack, like collectCalled.
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      if (instr.k === "callIndirect") {
        const params = [ValType.I32, ...instr.paramWasm.map((t) => valTypeByte(t))];
        // The same result list the body's own site derives (retWasmList for a
        // value-struct result, the single width otherwise), so both ends
        // intern one signature.
        const results = instr.retWasmList !== undefined
          ? instr.retWasmList.map((t) => valTypeByte(t))
          : instr.retWasm === "none"
            ? []
            : [valTypeByte(instr.retWasm)];
        types.intern(params, results);
      } else if (instr.k === "if") {
        stack.push(instr.else, instr.then);
      } else if (instr.k === "while") {
        stack.push(instr.body, instr.condInstrs);
      } else if (instr.k === "blockScope") {
        stack.push(instr.body);
      }
    }
  }
}

/**
 * The shape of one `concatN`: its piece count plus each piece's kind. A body
 * exists per shape — a scalar piece rides a raw value into the concat and is
 * formatted straight into the result buffer, so `2:str,i32` and `2:str,str`
 * are different runtime functions.
 */
function concatShapeKey(kinds: InterpPieceKind[]): string {
  return `${kinds.length}:${kinds.join(",")}`;
}

function concatShapeKinds(instr: Extract<IrInstr, { k: "concatN" }>): InterpPieceKind[] {
  return instr.pieceKinds ?? instr.pieces.map(() => "str" as const);
}

/** Collect the shape key (and kinds) of every `concatN`, through nesting. */
function collectConcatNShapes(instrs: IrInstr[], into: Map<string, InterpPieceKind[]>): void {
  // Explicit stack, like collectCalled.
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      switch (instr.k) {
        case "concatN": {
          const kinds = concatShapeKinds(instr);
          into.set(concatShapeKey(kinds), kinds);
          break;
        }
        case "if":
          stack.push(instr.else, instr.then);
          break;
        case "while":
          stack.push(instr.body, instr.condInstrs);
          break;
        case "blockScope":
          stack.push(instr.body);
          break;
      }
    }
  }
}

/**
 * Emit a complete standard WebAssembly binary for `module`.
 *
 * A module needs no host beyond linear memory unless the program writes output
 * or reads input, in which case it imports `wasi_snapshot_preview1.fd_write`
 * and/or `fd_read`. In `"hook"` oom mode the allocator reports a failed memory
 * grow through the imported `rho.oom` as a clean host error instead of a trap
 * (the default trap mode needs no import), and a module with a `main` also
 * imports `proc_exit` and exports a `_start` WASI-command wrapper that calls
 * `main` and relays its result to the process exit status, so engines run it
 * like a command.
 */
export function emitWasm(module: IrModule, sourcePath?: string, opts?: EmitOptions): Uint8Array {
  // Resolve the build options once, validating caller input here so a bad
  // option fails loudly at compile time instead of producing a module the
  // engine refuses.
  const oom = opts?.oom ?? "trap";
  if (oom !== "trap" && oom !== "hook") {
    throw new Error(`emitWasm: oom must be "trap" or "hook", found ${String(opts?.oom)}`);
  }
  // The build's feature declaration: unknown names fail here, before any
  // bytes are built, with the known set named — a build never records a
  // tier the feature law does not define (features.ts).
  if (opts?.features !== undefined) {
    for (const feature of opts.features) {
      if (!isWasmFeatureName(feature)) {
        throw new Error(`emitWasm: unknown build feature '${feature}' — known features: ${WASM_FEATURES.join(", ")}`);
      }
    }
  }
  // A library build has no program surface: `main` is neither a root nor an
  // export, so no `_start` wrapper or `proc_exit` import may exist either.
  const libraryBuild = opts?.library === true;
  const requestedPages = opts?.initialPages;
  if (
    requestedPages !== undefined &&
    (!Number.isInteger(requestedPages) || requestedPages < 1 || requestedPages > 65536)
  ) {
    throw new Error(`emitWasm: initialPages must be an integer in 1..65536, found ${String(opts?.initialPages)}`);
  }
  // The static data (runtime low-memory areas below the string pool, the pool
  // itself, and — below those — the source name region) ends at `heapStart`,
  // where the bump allocator starts; a data segment reaching past the initial
  // memory makes instantiation fail before any code runs. Auto-fit default
  // builds up to the data's page count; an explicit initialPages that cannot
  // hold the data is a compile-time error naming the required page count.
  //
  // The run-report counter region (`EmitOptions.counters`) sits between the
  // two: three i32 words per defined function (allocations, dups, drops),
  // 8-aligned over the static data's end. Reserving for module.funcs — an
  // upper bound, since only the kept functions take ordinals — pins the
  // layout before the reachability walk runs; the unused tail stays zero.
  // Everything below reads `heapStart` (the effective bump-heap base), never
  // `module.heapStart` again.
  const countersOn = opts?.counters === true;
  const counterBase = countersOn ? (module.heapStart + 7) & ~7 : module.heapStart;
  // The instrumented build's frame shadow blocks (`debugInfo`, present only
  // when the lowering recorded step sites) ride after the counter region:
  // 8-byte slots back to back per frame under one shared (frame, stmt)
  // header. The block is zero-initialized memory — no data segment — so
  // reserving it here, before the auto-fit computes the page count, is the
  // whole placement; the spills write at `debugStepBase + frame.base +
  // slot` and the `rho_debug` section records the absolute base.
  const debugInfo = module.debugInfo;
  const debugStepBase = debugInfo !== undefined ? (countersOn ? counterBase + 12 * module.funcs.length : module.heapStart) : -1;
  // The coverage build's counter region (`EmitOptions.coverage`) rides
  // after the shadow blocks: one i32 word per statement slot, zero-initialized
  // memory like the shadows (no data segment — reserving it here is the
  // whole placement). The stamps bump `covBase + 4*slot`; the `rho_debug`
  // section's `cov` payload and `EmitReport.coverage` record the absolute
  // base and the statement spans. A build without the instrumentation (or
  // without statement boundaries — the lowering records no map for one)
  // leaves `covBase` negative and every byte below the heap exactly as it
  // was.
  const covStmts = module.coverage?.stmts;
  const covBase =
    opts?.coverage === true && covStmts !== undefined && covStmts.length > 0
      ? debugInfo !== undefined
        ? debugStepBase + debugInfo.shadowBytes
        : countersOn
          ? counterBase + 12 * module.funcs.length
          : module.heapStart
      : -1;
  // The gc builds' shape table (`EmitOptions.cycleCollector` / `heapReset`)
  // rides the static data above everything else: its word count is a pure
  // function of the module's types, so the reservation sized here — before
  // the auto-fit computes the page count — and the segment written at the
  // end of assembly come from the same builder. The hook words patch after
  // the kept functions are numbered; the size does not depend on them.
  const gcOn = opts?.cycleCollector === true || opts?.heapReset === true;
  const gcShapeInfo = gcOn ? buildGcShapeTable(module) : undefined;
  const beforeShapes =
    covBase >= 0
      ? covBase + 4 * covStmts!.length
      : debugInfo !== undefined
        ? debugStepBase + debugInfo.shadowBytes
        : countersOn
          ? counterBase + 12 * module.funcs.length
          : module.heapStart;
  let heapStart =
    gcShapeInfo !== undefined
      ? ((beforeShapes + 7) & -8) + gcShapeInfo.words.length * 4
      : beforeShapes;
  // A gc build's static raw free-list head table (`FREE_LIST_CLASSES` words,
  // see FREE_HEADS): 8-aligned between the other static regions and the
  // shape table, zero-initialized memory so the heads start empty. Only gc
  // builds carry it; every other build's layout is untouched.
  if (gcOn) {
    gcRawHeads = heapStart;
    heapStart += FREE_LIST_CLASSES * 4;
  }
  const dataPages = Math.ceil(heapStart / 65536);
  let initialPages: number;
  if (requestedPages === undefined) {
    initialPages = Math.max(1, dataPages);
    if (initialPages > 65536) {
      throw new Error(
        `emitWasm: the module's static data ends at byte ${heapStart}, needing ${dataPages} pages — past the 65536-page wasm limit`,
      );
    }
  } else if (requestedPages < dataPages) {
    throw new Error(
      `emitWasm: initialPages ${requestedPages} cannot hold this module's static data, which ends at byte ${heapStart} and needs ${dataPages} pages (64 KiB each); pass at least ${dataPages}, or drop initialPages to auto-fit`,
    );
  } else {
    initialPages = requestedPages;
  }
  let maxPages = opts?.maxPages;
  if (opts?.fixedMemory === true) {
    // Fixed mode pins the maximum at the (effective) initial size; a
    // different explicit maximum contradicts the mode and is rejected.
    if (maxPages !== undefined && maxPages !== initialPages) {
      throw new Error("emitWasm: fixedMemory pins the memory maximum to initialPages; pass maxPages = initialPages or drop it");
    }
    maxPages = initialPages;
  } else if (
    maxPages !== undefined &&
    (!Number.isInteger(maxPages) || maxPages < initialPages || maxPages > 65536)
  ) {
    throw new Error(`emitWasm: maxPages must be an integer of at least initialPages (${initialPages}), found ${String(opts?.maxPages)}`);
  }
  oomEmit = oom;
  fixedMemoryEmit = opts?.fixedMemory === true;
  // The debug build's overflow checks (`EmitOptions.debug`): the sites the
  // lowering stamped carry their per-op test and the kind-9 record; a
  // release build stamps nothing, so the predicate can never fire and the
  // module stays byte-identical to the unchecked shape. The instrumented
  // `"full"` build carries every plain-debug instrument too.
  const debugOn = opts?.debug === true || opts?.debug === "full";
  overflowChecksEmit = debugOn;
  // The same flag's shadow call stack: calls push (caller name, call site)
  // onto the linear-memory trace stack, returns pop. The name map comes from
  // the lowering (debug builds intern every function's name into the pool).
  traceEmit = debugOn;
  traceNamesEmit = traceEmit ? module.traceNames : undefined;
  // The step hook's spill context: the shadow region's absolute base and the
  // frames by function name. Present only on an instrumented build whose
  // lowering recorded step sites — a build without them (and every other
  // build) leaves the emitter's call path untouched.
  debugStepEmit =
    debugInfo !== undefined
      ? {
          base: debugStepBase,
          frames: new Map(debugInfo.frames.map((f) => [f.name, f])),
        }
      : undefined;
  covEmitBase = covBase;
  // The leak report's allocation log (`EmitOptions.allocLog`): a release
  // build emits none of it — the table helpers stay out, and the module
  // stays byte-identical to the unchecked shape.
  allocLogEmit = opts?.allocLog === true;
  // The cycle registry (`EmitOptions.cycleCollector` / `heapReset`): either
  // flag links every allocation; the collector's helpers join only with the
  // collector flag. Off in every other build — byte-identical to the plain
  // shape. The shape table's base lands above every other static region,
  // 8-aligned; the gc globals follow the core four (assigned after the
  // stack-budget check decided whether g_stack exists).
  gcEmit = gcOn;
  gcCollectEmit = opts?.cycleCollector === true;
  gcShapesBase = gcShapeInfo !== undefined ? (beforeShapes + 7) & -8 : 0;
  // The stack-budget check defaults on; `false` (or the CLI's
  // `stack-budget = 0`) removes it entirely — no g_stack global, no prologue
  // work, no frame-size measurement.
  const stackBudget = opts?.stackBudget === undefined ? DEFAULT_STACK_BUDGET : opts.stackBudget;
  if (stackBudget !== false && (!Number.isInteger(stackBudget) || stackBudget < 1 || stackBudget > 0x7fffffff)) {
    throw new Error(`emitWasm: stackBudget must be a positive integer or false, found ${String(opts?.stackBudget)}`);
  }
  stackEmit = stackBudget === false ? { on: false, budget: DEFAULT_STACK_BUDGET } : { on: true, budget: stackBudget };
  // The gc globals follow the core four (g_heap_ptr, g_live_objects,
  // g_trap_offset, and g_stack when the check is on): the registry head in
  // every gc build, then — a collector build only — the scratch stack's
  // base/top/cap. The body emitters embed the indices.
  globalGcHead = gcEmit ? (stackEmit.on ? 4 : 3) : -1;
  globalGcWorkBase = gcCollectEmit ? globalGcHead + 1 : -1;
  globalGcWorkTop = gcCollectEmit ? globalGcHead + 2 : -1;
  globalGcWorkCap = gcCollectEmit ? globalGcHead + 3 : -1;

  const types = new TypeTable();
  const funcTypeIndices: number[] = [];
  const bodies: Uint8Array[] = [];
  const funcIndices = new Map<string, number>();
  const runtimeWithResult = new Set<string>();
  const runtimeInlineEnumResults = new Map<string, number>();
  const runtimeGroupResults = new Map<string, number>();

  const I = ValType.I32;
  const J = ValType.I64;
  /** Shorthand for the f64 wide-slot variants below (`8f` suffix). */
  const F = ValType.F64;

  // Fixed runtime function signatures (ordinals 0..39; the lazily included
  // wide-slot and borrowed-receiver collection variants follow, then the text
  // helpers). `rho_alloc` takes the allocation site as its third argument in
  // an alloc-log build — the emitter appends the argument at every call site
  // (see emitAllocSiteArg) — and keeps the two-argument shape otherwise.
  const runtimeDefs: [string, number[], number[], boolean][] = [
    ["rho_alloc", allocLogEmit ? [I, I, I] : [I, I], [I], true],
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
  ];

  // Helpers for text. Each is included only when the program calls it. They
  // are registered in order, so a helper may call the ones before it. The
  // `calls` arrays name the fixed runtime helpers each body calls (allocation,
  // consumption) as well as their text-group siblings.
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
      params: [],
      results: [I],
      calls: ["rho_str_concat", "rho_alloc_string"],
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
      calls: ["rho_alloc", "rho_drop"],
      body: () => emitRhoStrCharAtBody(),
    },
    {
      name: "rho_str_chars_count",
      params: [I],
      results: [I],
      calls: ["rho_drop"],
      body: () => emitRhoStrCharsCountBody(),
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
    { name: "rho_array_push1", params: [I, I], results: [], calls: ["rho_drop", "rho_raw_alloc"], body: () => emitRhoArrayPushBody(BYTE_SLOT) },
    { name: "rho_array_pop1", params: [I], results: [I], calls: ["rho_drop", "__rho_trap"], body: () => emitRhoArrayPopBody(BYTE_SLOT) },
    { name: "rho_array_new8", params: [I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewBody(WIDE_SLOT) },
    { name: "rho_array_push8", params: [I, J], results: [], calls: ["rho_drop", "rho_raw_alloc"], body: () => emitRhoArrayPushBody(WIDE_SLOT) },
    { name: "rho_array_pop8", params: [I], results: [J], calls: ["rho_drop", "__rho_trap"], body: () => emitRhoArrayPopBody(WIDE_SLOT) },
    { name: "rho_array_new8f", params: [I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewBody(F64_SLOT) },
    { name: "rho_array_push8f", params: [I, F], results: [], calls: ["rho_drop", "rho_raw_alloc"], body: () => emitRhoArrayPushBody(F64_SLOT) },
    { name: "rho_array_pop8f", params: [I], results: [F], calls: ["rho_drop", "__rho_trap"], body: () => emitRhoArrayPopBody(F64_SLOT) },
    // The preallocating constructor's width twins (the suffix attaches after
    // the `_cap` marker, like the plain `rho_array_new1/8/8f` family).
    { name: "rho_array_new_cap1", params: [I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewCapBody(BYTE_SLOT) },
    { name: "rho_array_new_cap8", params: [I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewCapBody(WIDE_SLOT) },
    { name: "rho_array_new_cap8f", params: [I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoArrayNewCapBody(F64_SLOT) },
    // The `Array.new(count, fill)` constructor's width twins: byte-packed
    // and wide-slot fills (scalar elements only — a heap-typed fill is a
    // word-slot concern and rides the fixed `rho_array_fill_val_h`).
    { name: "rho_array_fill_val1", params: [I, I, I], results: [I], calls: ["rho_alloc", "rho_raw_alloc"], body: () => emitRhoFillValBody(BYTE_SLOT) },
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
    { name: "rho_array_push1_b", params: [I, I], results: [], calls: ["rho_raw_alloc"], body: () => emitRhoArrayPushBody(BYTE_SLOT, false) },
    { name: "rho_array_pop1_b", params: [I], results: [I], calls: ["__rho_trap"], body: () => emitRhoArrayPopBody(BYTE_SLOT, false) },
    { name: "rho_array_push8_b", params: [I, J], results: [], calls: ["rho_raw_alloc"], body: () => emitRhoArrayPushBody(WIDE_SLOT, false) },
    { name: "rho_array_pop8_b", params: [I], results: [J], calls: ["__rho_trap"], body: () => emitRhoArrayPopBody(WIDE_SLOT, false) },
    { name: "rho_array_push8f_b", params: [I, F], results: [], calls: ["rho_raw_alloc"], body: () => emitRhoArrayPushBody(F64_SLOT, false) },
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
    { name: "rho_bytes_push_b", params: [I, I], results: [], calls: ["rho_raw_alloc"], body: () => emitRhoBytesPushBody(false) },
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
    { name: "rho_str_char_at_o", params: [I, I], results: [I, I], calls: ["rho_drop"], body: () => emitRhoStrCharAtInlineBody() },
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
  const allFuncs = new Map<string, IrFunc>();
  for (const fn of module.funcs) {
    allFuncs.set(fn.name, fn);
  }
  const rawTable: string[] = module.table ?? [];
  const reachable = new Set<string>();
  const reachWorklist: IrFunc[] = [];
  // The keep-reason graph the build report renders: for each discovered
  // function, the edge that FIRST discovered it — the root reason (the
  // program entry or a pub export) or the discovering parent plus the edge
  // kind. The chain follows parents to a root. First-discovery makes the
  // chain deterministic (the walk's worklist order is deterministic), even
  // where several callers could vouch for one function.
  const keptVia = new Map<string, { parent: string | undefined; how: "program entry" | "export" | "call" | "closure" | "vtable" | "drop hook" }>();
  const mainRoot = libraryBuild ? undefined : allFuncs.get("main");
  if (mainRoot !== undefined) {
    reachable.add("main");
    keptVia.set("main", { parent: undefined, how: "program entry" });
    reachWorklist.push(mainRoot);
  }
  for (const fn of module.funcs) {
    if (fn.exported === true && !reachable.has(fn.name)) {
      reachable.add(fn.name);
      keptVia.set(fn.name, { parent: undefined, how: "export" });
      reachWorklist.push(fn);
    }
  }
  const scanReachability = (instrs: IrInstr[], from: string): void => {
    const stack: IrInstr[][] = [instrs];
    while (stack.length > 0) {
      for (const instr of stack.pop()!) {
        if (instr.k === "call") {
          const callee = allFuncs.get(instr.func);
          if (callee !== undefined && !reachable.has(instr.func)) {
            reachable.add(instr.func);
            keptVia.set(instr.func, { parent: from, how: "call" });
            reachWorklist.push(callee);
          }
        } else if (instr.k === "allocClosure") {
          const name = rawTable[instr.fnSlot];
          const callee = name !== undefined ? allFuncs.get(name) : undefined;
          if (name !== undefined && callee !== undefined && !reachable.has(name)) {
            reachable.add(name);
            keptVia.set(name, { parent: from, how: "closure" });
            reachWorklist.push(callee);
          }
        } else if (instr.k === "allocDyn") {
          // A trait object's vtable spans consecutive slots.
          for (let s = instr.vtableSlot; s < instr.vtableSlot + instr.vtableCount; s++) {
            const name = rawTable[s];
            const callee = name !== undefined ? allFuncs.get(name) : undefined;
            if (name !== undefined && callee !== undefined && !reachable.has(name)) {
              reachable.add(name);
              keptVia.set(name, { parent: from, how: "vtable" });
              reachWorklist.push(callee);
            }
          }
        } else if (instr.k === "if") {
          stack.push(instr.else, instr.then);
        } else if (instr.k === "while") {
          stack.push(instr.body, instr.condInstrs);
        } else if (instr.k === "blockScope") {
          stack.push(instr.body);
        }
      }
    }
  };
  while (reachWorklist.length > 0) {
    const next = reachWorklist.pop()!;
    scanReachability(next.body, next.name);
  }
  // Drop hooks: a struct carrying an `impl Drop` has its `drop` method
  // dispatched by the runtime disposal walk — `rho_drop` calls it the moment
  // the struct's strong count reaches zero — never by an IR `call`, so the
  // ordinary edges above cannot vouch for it. Any reachable function that can
  // construct the struct (an `allocStruct` of its type tag) can bring an
  // object to that death, so the construction sites root the hook exactly
  // like a call edge, and the walk resumes: the hook body's own calls join
  // the reachable set, and its runtime-helper calls join `called` below with
  // every other kept function's. A struct built only in dead code keeps its
  // hook out of the module, like any other dead function.
  const dropHookByTag = new Map<number, IrFunc>();
  for (const s of module.structs) {
    if (s.dropFunc === undefined) continue;
    const hook = allFuncs.get(s.dropFunc);
    if (hook !== undefined) dropHookByTag.set(s.typeId, hook);
  }
  if (dropHookByTag.size > 0) {
    const constructed = new Set<number>();
    const scanConstructs = (instrs: IrInstr[]): void => {
      const stack: IrInstr[][] = [instrs];
      while (stack.length > 0) {
        for (const instr of stack.pop()!) {
          if (instr.k === "allocStruct") {
            constructed.add(instr.typeId);
          } else if (instr.k === "if") {
            stack.push(instr.else, instr.then);
          } else if (instr.k === "while") {
            stack.push(instr.body, instr.condInstrs);
          } else if (instr.k === "blockScope") {
            stack.push(instr.body);
          }
        }
      }
    };
    for (const fn of module.funcs) {
      if (fn.extern === undefined && reachable.has(fn.name)) scanConstructs(fn.body);
    }
    for (const [tag, hook] of dropHookByTag) {
      if (constructed.has(tag) && !reachable.has(hook.name)) {
        reachable.add(hook.name);
        keptVia.set(hook.name, { parent: undefined, how: "drop hook" });
        reachWorklist.push(hook);
      }
    }
    while (reachWorklist.length > 0) {
      const next = reachWorklist.pop()!;
      scanReachability(next.body, next.name);
    }
  }
  /**
   * The keep chain of one kept function, root first, ending at the
   * function's own direct reason. Each step names the function it vouches
   * for and how it entered: the root carries its own reason (`main
   * (program entry)`, `foo (export)`), every further step names the
   * discovering edge — `helper (called by main)`, `body (closure in
   * helper)`, `impl (vtable in caller)` — so the last step restates the
   * reported function's direct keep reason and every line reads whole on
   * its own.
   */
  const keepChainOf = (name: string): string[] => {
    const steps: { name: string; via: { parent: string | undefined; how: string } }[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = name;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const via = keptVia.get(cur);
      if (via === undefined) break;
      steps.push({ name: cur, via });
      cur = via.parent;
    }
    return steps.reverse().map(({ name: n, via }) => {
      if (via.parent === undefined) return `${n} (${via.how})`;
      const how = via.how === "call" ? "called by" : via.how === "closure" ? "closure in" : "vtable in";
      return `${n} (${how} ${via.parent})`;
    });
  };
  // Extern declarations are import entries, not defined functions: a
  // reachable one joins the import section (in declaration order), an
  // uncalled one contributes nothing — tree-shaking keeps the import section
  // to what the code actually calls, so a module whose only extern is dead
  // still loads with an empty import object.
  const keptExterns = module.funcs.filter((fn) => fn.extern !== undefined && reachable.has(fn.name));
  const keptFuncs = module.funcs.filter((fn) => fn.extern === undefined && reachable.has(fn.name));

  // Per-function emission plans: which element-access call sites expand in
  // place (the rest keep the runtime call, included by name below), and which
  // temporary round trips fold away. One decision drives both the inclusion
  // set and the emitter.
  const plans = new Map<IrFunc, FnPlan>();
  for (const fn of keptFuncs) {
    plans.set(fn, planFunc(fn));
  }

  // Funcref-table slots the kept bodies still reference. Slots whose only
  // creator died with the dead code leave too, and the rest renumber densely;
  // `allocClosure` constants rewrite through `slotRemap` (an identity map when
  // nothing moved, left undefined so bodies emit unchanged).
  const referencedSlots = new Set<number>();
  for (const fn of keptFuncs) {
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      for (const instr of stack.pop()!) {
        if (instr.k === "allocClosure") {
          referencedSlots.add(instr.fnSlot);
        } else if (instr.k === "allocDyn") {
          for (let s = instr.vtableSlot; s < instr.vtableSlot + instr.vtableCount; s++) {
            referencedSlots.add(s);
          }
        } else if (instr.k === "if") {
          stack.push(instr.else, instr.then);
        } else if (instr.k === "while") {
          stack.push(instr.body, instr.condInstrs);
        } else if (instr.k === "blockScope") {
          stack.push(instr.body);
        }
      }
    }
  }
  let keptTable: string[] | undefined;
  let slotRemap: Map<number, number> | undefined;
  if (rawTable.length > 0 && referencedSlots.size !== rawTable.length) {
    keptTable = [];
    slotRemap = new Map<number, number>();
    for (let slot = 0; slot < rawTable.length; slot++) {
      if (!referencedSlots.has(slot)) continue;
      slotRemap.set(slot, keptTable.length);
      keptTable.push(rawTable[slot]!);
    }
    // Every slot a kept body creates must name a function the reachability
    // walk kept (the walk visits the same bodies), so the compacted table can
    // never name a dropped function.
    for (const name of keptTable) {
      if (!reachable.has(name)) {
        throw new Error(`internal: funcref table kept an entry for unreachable function '${name}'`);
      }
    }
  }

  // Validation net: a kept body naming a dropped function would emit a call
  // into the runtime's index space — broken code — so it fails loudly here
  // instead. (Runtime-helper calls resolve through `called` below and never
  // hit this check; only user-function names are user-visible here.)
  const keptDirectCalls = new Set<string>();
  for (const fn of keptFuncs) {
    collectCalled(fn.body, keptDirectCalls, plans.get(fn)?.elementInline);
  }
  for (const name of keptDirectCalls) {
    if (allFuncs.has(name) && !reachable.has(name)) {
      throw new Error(`internal: reachable function calls dropped function '${name}'`);
    }
  }
  // A kept `call_indirect` implies closure envs can exist at runtime, which
  // implies a kept `allocClosure` — so the compacted table can never be empty
  // while an indirect call survives.
  if (keptTable !== undefined) {
    let keptIndirect = 0;
    for (const fn of keptFuncs) {
      const stack: IrInstr[][] = [fn.body];
      while (stack.length > 0) {
        for (const instr of stack.pop()!) {
          if (instr.k === "callIndirect") keptIndirect += 1;
          else if (instr.k === "if") stack.push(instr.else, instr.then);
          else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
          else if (instr.k === "blockScope") stack.push(instr.body);
        }
      }
    }
    if (keptIndirect > 0 && keptTable.length === 0) {
      throw new Error("internal: indirect calls survived but every funcref table slot was dropped");
    }
  }

  const called = new Set<string>();
  for (const fn of keptFuncs) {
    collectCalled(fn.body, called, plans.get(fn)?.elementInline);
  }
  // Several instruction kinds call runtime helpers directly from the
  // instruction emitter instead of going through named `call` instructions, so
  // the walk above cannot see them. Note the helpers each one needs: the
  // allocation cells (`allocStruct` / `allocEnum` / `allocClosure`) call
  // `rho_alloc`; the reference-count instructions (`dup`, `dupReg`, `drop`,
  // `dropField`) call the strong or the weak twin depending on the local's
  // static type.
  const noteDirectHelperCalls = (fn: IrFunc): void => {
    const stack: IrInstr[][] = [fn.body];
    while (stack.length > 0) {
      for (const instr of stack.pop()!) {
        switch (instr.k) {
          case "allocStruct":
          case "allocEnum":
          case "allocClosure":
          case "allocDyn":
            called.add("rho_alloc");
            break;
          case "dup":
            called.add(isWeak(fn.locals[instr.src!]!.type) ? "rho_weak_dup" : "rho_dup");
            break;
          case "dupReg":
            called.add(isWeak(fn.locals[instr.reg!]!.type) ? "rho_weak_dup" : "rho_dup");
            break;
          case "dropField":
            called.add(instr.weak ? "rho_weak_drop" : "rho_drop");
            break;
          case "drop":
            called.add(isWeak(fn.locals[instr.local!]!.type) ? "rho_weak_drop" : "rho_drop");
            break;
          case "if":
            stack.push(instr.else, instr.then);
            break;
          case "while":
            stack.push(instr.body, instr.condInstrs);
            break;
          case "blockScope":
            stack.push(instr.body);
            break;
        }
      }
    }
  };
  for (const fn of keptFuncs) {
    noteDirectHelperCalls(fn);
  }
  // `__rho_live_objects` is exported from every module (the host's exit-time
  // leak checks read it), so its helper is always in.
  called.add("__rho_live_objects");
  // The gc exports: `rho_gc_collect` only in a cycle-collector build,
  // `rho_abi_reset` only in a heap-reset one. Either flag's registry
  // machinery (the alloc/link/dead writes) rides the allocator bodies, whose
  // emit-time flags are already set — no inclusion edge for those.
  if (gcCollectEmit) {
    called.add("rho_gc_collect");
  }
  if (opts?.heapReset === true) {
    called.add("rho_abi_reset");
  }
  // The debug build's shadow call stack: every call site whose callee has a
  // rho frame pushes one entry through `__rho_trace_push` (the emitter
  // writes the pushes, not the IR — the IR `call`s keep their own names).
  // The helper comes in when the debug instrumentation is on AND at least
  // one kept body actually calls such a callee — a call-free debug module
  // (or one calling only runtime helpers and externs) carries neither the
  // pushes nor the body.
  if (traceEmit) {
    let anyKeptCall = false;
    const scanTraceCalls = (owner: IrFunc, instrs: IrInstr[]): boolean => {
      const stack: IrInstr[][] = [instrs];
      while (stack.length > 0) {
        for (const instr of stack.pop()!) {
          if (instr.k === "callIndirect") {
            // An indirect dispatch always targets a hoisted rho body.
            return true;
          }
          if (instr.k === "call") {
            // An inlined element-access site is not a call at run time, and
            // a runtime-helper or extern callee has no rho frame to pop the
            // entry — neither pushes.
            if (plans.get(owner)?.elementInline?.has(instr)) continue;
            const callee = allFuncs.get(instr.func);
            if (callee !== undefined && callee.extern === undefined) return true;
            continue;
          }
          if (instr.k === "if") stack.push(instr.else, instr.then);
          else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
          else if (instr.k === "blockScope") stack.push(instr.body);
        }
      }
      return false;
    };
    for (const fn of keptFuncs) {
      if (scanTraceCalls(fn, fn.body)) {
        anyKeptCall = true;
        break;
      }
    }
    if (anyKeptCall) {
      called.add("__rho_trace_push");
    }
  }
  // With the stack-budget check on, every function prologue's overflow path
  // calls `__rho_trap` directly (the emitter writes those calls, not the IR).
  if (stackEmit.on) {
    called.add("__rho_trap");
  } else {
    // Without the depth check the module may still hand-report: every plain
    // division's fault check, and — with the debug instrumentation on — every
    // overflow-checked `+`/`-`/`*`, calls `__rho_trap` from hand-emitted code
    // (no IR call exists for either), so their presence seeds the helper the
    // same way. A debug module keeps this scan meaningful too: overflowChecks
    // is on exactly when the stamp predicate can fire.
    const stack: IrInstr[][] = [];
    for (const fn of keptFuncs) {
      stack.push(fn.body);
    }
    let reports = false;
    while (stack.length > 0 && !reports) {
      for (const instr of stack.pop()!) {
        if (isPlainIntegerDivision(instr) || (overflowChecksEmit && isOverflowCheckedBinop(instr))) {
          reports = true;
          break;
        }
        if (instr.k === "if") stack.push(instr.else, instr.then);
        else if (instr.k === "while") stack.push(instr.body, instr.condInstrs);
        else if (instr.k === "blockScope") stack.push(instr.body);
      }
    }
    if (reports) {
      called.add("__rho_trap");
    }
  }
  // The n-ary concat helpers allocate their result and consume their pieces,
  // both through fixed runtime calls.
  const concatArityWanted = new Map<string, InterpPieceKind[]>();
  for (const fn of keptFuncs) {
    collectConcatNShapes(fn.body, concatArityWanted);
  }
  if (concatArityWanted.size > 0) {
    called.add("rho_alloc");
    called.add("rho_drop");
  }
  // The rich boundary (strings and byte buffers crossing as heap pointers
  // with the length in the object header at +12 — see wasm/abiwrappers.ts):
  // an export or a REACHABLE extern whose signature carries a rich value
  // needs the host-side `rho_abi_alloc(len, kind)` allocator exported (and
  // `rho_drop` under its boundary name `rho_abi_free` for the release side).
  // For the exports every rich value is one wasm i32 — the object pointer —
  // so the export always IS the function itself: no adapters stand between
  // the host and the module. For the externs the same pointer law holds: a
  // rich parameter is a borrow of an object the module owns, and a rich
  // RESULT is a pointer the HOST allocated through `rho_abi_alloc` — which
  // is exactly why a rich extern forces the helpers out: the host has
  // nothing to allocate through without them. The helpers call the runtime
  // directly — hand-emitted bodies, not IR, so the walks above cannot see
  // them. Seeds pull `rho_alloc`/`rho_raw_alloc` in through RUNTIME_DEPS.
  let hasRichBoundary = false;
  let hasRichExternResult = false;
  let hasObjBoundary = false;
  const isComposite = (value: RhoAbiValueType): boolean =>
    value.kind === "struct" || value.kind === "enum" || value.kind === "option" || value.kind === "result";
  const richResultOf = (fn: IrFunc): boolean => {
    const value =
      fn.retType.kind === "prim" && fn.retType.name === "unit" ? undefined : boundaryAbiValue(fn.retType);
    return value !== undefined && value.kind !== "scalar";
  };
  for (const fn of keptFuncs) {
    if (fn.exported !== true || fn.name === "main") continue;
    if (
      fn.params.some((p) => {
        const value = boundaryAbiValue(p.type);
        return value !== undefined && value.kind !== "scalar";
      }) ||
      richResultOf(fn)
    ) {
      hasRichBoundary = true;
      break;
    }
  }
  // A composite value (struct/enum/Option/Result — rho_abi v1) crosses as an object
  // the host builds or reads, so its exports also carry the shell allocator
  // `rho_abi_alloc_obj` (the buffer kinds need only the plain `rho_abi_alloc`).
  // Scanned over every export, independent of the rich scan above: the first
  // rich export may be a plain string one while a later one is composite.
  for (const fn of keptFuncs) {
    if (fn.exported !== true || fn.name === "main") continue;
    const value =
      fn.retType.kind === "prim" && fn.retType.name === "unit" ? undefined : boundaryAbiValue(fn.retType);
    if (
      fn.params.some((p) => {
        const pv = boundaryAbiValue(p.type);
        return pv !== undefined && isComposite(pv);
      }) ||
      (value !== undefined && isComposite(value))
    ) {
      hasObjBoundary = true;
      break;
    }
  }
  for (const fn of keptExterns) {
    if (
      fn.params.some((p) => {
        const value = boundaryAbiValue(p.type);
        return value !== undefined && value.kind !== "scalar";
      })
    ) {
      hasRichBoundary = true;
    }
    if (richResultOf(fn)) {
      hasRichBoundary = true;
      hasRichExternResult = true;
    }
  }
  if (hasRichBoundary) {
    called.add("rho_abi_alloc");
    // The free side is the runtime's own disposal walk, exported under its
    // boundary name — no second body to include.
    called.add("rho_drop");
  }
  if (hasObjBoundary) {
    // The composite kinds' shell allocator (see wasm/abiwrappers.ts); it
    // pulls `rho_alloc` in through RUNTIME_DEPS.
    called.add("rho_abi_alloc_obj");
  }
  if (hasRichExternResult) {
    // Every call site of a rich-result extern checks the returned pointer
    // for 0 (allocation failure — TRAP_KIND_EXTERN) and traps through
    // `__rho_trap`; the hand-emitted checks are not IR, so the helper is
    // seeded here. An uncalled rich extern keeps neither the helper nor the
    // import (keptExterns is the reachable set).
    called.add("__rho_trap");
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const helper of [...wideDefs, ...borrowDefs, ...textHelpers, ...inlineEnumDefs]) {
      if (!called.has(helper.name)) continue;
      for (const name of helper.calls) {
        if (!called.has(name)) {
          called.add(name);
          grew = true;
        }
      }
    }
  }
  const usedWide = wideDefs.filter((helper) => called.has(helper.name));
  const usedBorrow = borrowDefs.filter((helper) => called.has(helper.name));
  const usedInlineEnum = inlineEnumDefs.filter((helper) => called.has(helper.name));
  const usedHelpers = textHelpers.filter((helper) => called.has(helper.name));
  // The group-array family (inline value-struct elements): the names the
  // lowering emitted, read off `called` after the family fixpoint. Their
  // dependencies are fixed runtime names only, pulled in here ahead of the
  // fixed inclusion so the family and its allocators travel together.
  const groupDefs = [...called]
    .filter((name) => parseGroupArrayHelper(name) !== undefined)
    .sort()
    .map((name) => buildGroupArrayHelper(name));
  for (const helper of groupDefs) {
    for (const dep of helper.calls) called.add(dep);
  }

  // The fixed runtime's candidate bodies, keyed by the `FN_*` ordinal order of
  // `runtimeDefs`. Emitted twice for the included subset: once under the
  // provisional map below to discover the graph, once with the final indices.
  const fixedBodyEmitters: (() => Uint8Array)[] = [
    emitRhoAllocBody,
    emitRhoDupBody,
    () => emitRhoDropBody(module),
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
    emitRhoTrapBody,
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
    emitGcWalkBody,
    () => emitGcDisposeOneBody(() => types.intern([I], [])),
    emitGcCollectBody,
    () => emitGcResetBody(() => types.intern([I], [])),
    emitGcChildBody,
  ];
  if (fixedBodyEmitters.length !== runtimeDefs.length) {
    throw new Error("internal: fixed runtime body list and signature list disagree");
  }
  if (RUNTIME_DEPS.length !== runtimeDefs.length) {
    throw new Error("internal: fixed runtime dependency list and signature list disagree");
  }

  // Close `called` over the fixed runtime's call graph. The weak-disposal
  // edge out of `rho_drop` is the one module-dependent entry: the walk inside
  // the drop body references `rho_weak_drop` only when some type in the module
  // actually has a weak slot to dispose. In trap OOM mode the two allocators'
  // grow paths report through `__rho_trap`, which is then part of their
  // bodies' edge sets.
  const fixedDeps = RUNTIME_DEPS.map((deps, ord) => {
    const out = ord === FN_RHO_DROP && moduleHasWeakSlots(module) ? [...deps, FN_RHO_WEAK_DROP] : [...deps];
    // A gc build's death walk computes the class-end trailer through the
    // class ladder (the registry section's class-end law); the class index
    // for the free-list push is a standing edge, the class size joins only
    // here.
    if (gcEmit && ord === FN_RHO_DROP) out.push(FN_RHO_CLASS_SIZE);
    // The alloc-log build's table edges: `rho_alloc`'s tail files every
    // allocation, the disposal walk removes every death. (A release build
    // emits neither call and pulls neither helper.)
    if (allocLogEmit && ord === FN_RHO_ALLOC) out.push(FN_RHO_ALLOCLOG_PUT);
    if (allocLogEmit && ord === FN_RHO_DROP) out.push(FN_RHO_ALLOCLOG_REMOVE);
    // A build with both the log and the collector: the collector's own
    // disposal tombstones the leak-report entry too, so the table keeps
    // counting exactly what `__rho_live_objects` counts.
    if (allocLogEmit && ord === FN_RHO_GC_DISPOSE_ONE) out.push(FN_RHO_ALLOCLOG_REMOVE);
    // In trap OOM mode every body with a bump path (the two allocators, the
    // drop-stack reservation, the trace-stack reservation and the alloc-log
    // table's growth) reports through `__rho_trap`.
    if (
      oomEmit === "trap" &&
      (ord === FN_RHO_ALLOC || ord === FN_RHO_RAW_ALLOC || ord === FN_RHO_DROP_PUSH ||
        ord === FN_RHO_TRACE_PUSH || ord === FN_RHO_ALLOCLOG_PUT || ord === FN_RHO_GC_PUSH)
    ) {
      out.push(FN_RHO_TRAP);
    }
    return out;
  });
  for (let grew = true; grew; ) {
    grew = false;
    for (let ord = 0; ord < runtimeDefs.length; ord++) {
      if (!called.has(runtimeDefs[ord]![0])) continue;
      for (const dep of fixedDeps[ord]!) {
        const name = runtimeDefs[dep]![0];
        if (!called.has(name)) {
          called.add(name);
          grew = true;
        }
      }
    }
  }

  // The imports a module can have, decided only now that `called` has closed
  // over every inclusion edge: WASI `fd_write` for a program that writes
  // output, `fd_read` for one that reads input, `proc_exit` for the `_start`
  // wrapper a module with a `main` carries, and — hook OOM mode only — the
  // compiler's own `rho.oom` when allocation is reachable (trap mode, the
  // default, reports through the trap record and needs no import; a module
  // that cannot allocate imports nothing in either mode). After them, one
  // entry per REACHABLE extern declaration, in declaration order. Duplicates
  // never arise: the wasm field name is the extern's (module-qualified) name
  // and names are unique per program, so there is nothing to dedupe — two
  // externs of one host module are two imports under distinct field names.
  // All imports come first in the function index space, in this order.
  heapBase = heapStart;
  // fd_write comes with the print helpers, direct twins included: a module
  // that only prints integers never carries the string-printing twin but still
  // needs the import.
  const wantsWrite =
    called.has("rho_print") ||
    called.has("rho_print_i32") ||
    called.has("rho_print_byte") ||
    called.has("rho_print_u32") ||
    called.has("rho_print_i64") ||
    called.has("rho_print_u64") ||
    called.has("rho_print_char");
  const wantsRead = called.has("rho_read_line");
  // A library build has no `_start` wrapper, so a `main` defined in the
  // source is inert: no proc_exit import may ride on it.
  const mainFunc = libraryBuild ? undefined : module.funcs.find((fn) => fn.name === "main");
  // proc_exit is only called by the `_start` wrapper of a status-returning
  // main (i32 or i64); a unit main's wrapper returns to the engine, so a
  // quiet unit-main program imports nothing at all.
  const wantsProcExit =
    mainFunc !== undefined && (mainFunc.wasmRet === "i32" || mainFunc.wasmRet === "i64");
  // The shadow-stack push counts as allocation-reachable too: its region
  // grow is a bump path, and in hook mode it reports through the same
  // `rho.oom` import the allocators use — a debug module whose only bump
  // path is the trace region still needs the import (or the helper would
  // reference a function index the module never imported).
  const wantsOom =
    oomEmit === "hook" &&
    (called.has("rho_alloc") || called.has("rho_raw_alloc") || called.has("__rho_trace_push"));
  const imports: { module: string; name: string; typeIndex: number }[] = [];
  if (wantsOom) {
    fnRhoOom = imports.length;
    imports.push({ module: "rho", name: "oom", typeIndex: types.intern([], []) });
  } else {
    fnRhoOom = -1;
  }
  if (wantsWrite) {
    fnFdWrite = imports.length;
    imports.push({ module: "wasi_snapshot_preview1", name: "fd_write", typeIndex: types.intern([I, I, I, I], [I]) });
  } else {
    fnFdWrite = -1;
  }
  if (wantsRead) {
    fnFdRead = imports.length;
    imports.push({ module: "wasi_snapshot_preview1", name: "fd_read", typeIndex: types.intern([I, I, I, I], [I]) });
  } else {
    fnFdRead = -1;
  }
  if (wantsProcExit) {
    fnProcExit = imports.length;
    imports.push({ module: "wasi_snapshot_preview1", name: "proc_exit", typeIndex: types.intern([I], []) });
  } else {
    fnProcExit = -1;
  }
  // Extern imports: signature from the stub (boundary scalars — the same
  // encoding the defined functions use), field name as declared. Their
  // absolute indices land between the fixed imports and the runtime helpers,
  // so call sites resolve them through the same `funcIndices` table.
  for (const fn of keptExterns) {
    const ext = fn.extern!;
    imports.push({
      module: ext.module,
      name: ext.name,
      typeIndex: types.intern(
        fn.params.filter((p) => p.wasm !== "none").map((p) => valTypeByte(p.wasm as WasmVal)),
        fn.wasmRet === "none" ? [] : [valTypeByte(fn.wasmRet)],
      ),
    });
    funcIndices.set(fn.name, imports.length - 1);
  }
  importedFuncs = imports.length;

  // Fixed runtime helpers: the included ones, densely ranked so the module
  // carries no dead entries. `rtMap` now holds the final indices; every final
  // body resolves `rt(...)` through it.
  const usedFixed: number[] = [];
  runtimeDefs.forEach(([name], ord) => {
    if (called.has(name)) usedFixed.push(ord);
  });
  rtMap.fill(-1);
  usedFixed.forEach((ord, rank) => {
    rtMap[ord] = fidx(rank);
    const [name, params, results, hasRes] = runtimeDefs[ord]!;
    funcTypeIndices.push(types.intern(params, results));
    funcIndices.set(name, fidx(rank));
    if (hasRes) runtimeWithResult.add(name);
  });

  // Wide-slot variants the program needs: signatures first, so the snapshot
  // bodies below can resolve their sibling indices by name.
  usedWide.forEach((helper, n) => {
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(usedFixed.length + n));
    if (helper.results.length > 0) runtimeWithResult.add(helper.name);
  });

  // Borrowed-receiver variants the program needs, registered right after the
  // wide ones (their bodies resolve only fixed-runtime and wide indices).
  usedBorrow.forEach((helper, n) => {
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(usedFixed.length + usedWide.length + n));
    if (helper.results.length > 0) runtimeWithResult.add(helper.name);
  });

  // The runtime bodies are GENERATED after the user function indices below
  // are assigned: the disposal walk inside `rho_drop` calls user drop hooks
  // (a struct's `impl Drop` method) by absolute index, and those indices
  // only exist once `keptFuncs` is numbered. Deferring the generation keeps
  // both orders the bytes depend on — the type section interns in its
  // original sequence (fixed, wide, borrowed, inline-enum lookup, text,
  // concat, then user), and the code section receives the runtime bodies
  // before the user bodies exactly as before — so a module without drop
  // hooks assembles to the same bytes the direct generation produced.
  const runtimeBodyEmitters: (() => Uint8Array)[] = [];

  // Inline-enum lookup variants, registered right after the borrowed ones.
  // NOT in `runtimeWithResult`: they answer two (or three) wasm values, the
  // count the discarded-result drop path takes from the entry's results list
  // through `calleeResultSlots`.
  usedInlineEnum.forEach((helper, n) => {
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(usedFixed.length + usedWide.length + usedBorrow.length + n));
    runtimeInlineEnumResults.set(helper.name, helper.results.length);
  });

  // Fixed runtime helper bodies, in the included order, now that `rtMap`
  // carries the final dense indices.
  for (const ord of usedFixed) {
    runtimeBodyEmitters.push(fixedBodyEmitters[ord]!);
  }

  // Wide-slot variants, in registration order.
  usedWide.forEach((helper) => {
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  // Borrowed-receiver variants, in registration order.
  usedBorrow.forEach((helper) => {
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  // Inline-enum lookup bodies, in registration order — deferred with the
  // rest (the disposal walk's drop-hook indices must exist first), slotting
  // in exactly where the type section interned their signatures.
  usedInlineEnum.forEach((helper) => {
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  // Text helpers the program uses
  usedHelpers.forEach((helper, n) => {
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(usedFixed.length + usedWide.length + usedBorrow.length + usedInlineEnum.length + n));
    if (helper.results.length > 0) runtimeWithResult.add(helper.name);
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  // N-ary concat: one body per piece count the module actually uses, each
  // taking the pieces on the operand stack (see emitRhoStrConcatNBody). They
  // come after the wide variants and the text helpers, in that order. The
  // arities were collected before the inclusion fixpoint (their helpers pull
  // fixed runtime calls into `called`).
  const concatNArities = new Map<string, number>();
  const sortedShapes = Array.from(concatArityWanted.keys()).sort();
  const concatNBase = usedFixed.length + usedWide.length + usedBorrow.length + usedInlineEnum.length + usedHelpers.length;
  sortedShapes.forEach((key, n) => {
    const kinds = concatArityWanted.get(key)!;
    funcTypeIndices.push(
      types.intern(kinds.map((kind) => (kind === "i64" || kind === "u64" ? J : I)), [I]),
    );
    funcIndices.set(`rho_str_concat_n/${key}`, fidx(concatNBase + n));
    runtimeWithResult.add(`rho_str_concat_n/${key}`);
    concatNArities.set(key, fidx(concatNBase + n));
    runtimeBodyEmitters.push(() => emitRhoStrConcatNBody(kinds));
  });

  // Group-array (inline value-struct) variants, registered after the concat
  // bodies. NOT in `runtimeWithResult`: the multi-result helpers answer one
  // wasm value per member, the count the discarded-result drop path takes
  // from the entry through `calleeResultSlots` (same law as the inline-enum
  // lookup flavors).
  const groupBase = concatNBase + sortedShapes.length;
  groupDefs.forEach((helper, n) => {
    funcTypeIndices.push(types.intern(helper.params, helper.results));
    funcIndices.set(helper.name, fidx(groupBase + n));
    runtimeGroupResults.set(helper.name, helper.results.length);
    runtimeBodyEmitters.push(() => helper.body((name) => funcIndices.get(name)!));
  });

  const runtimeCount = runtimeBodyEmitters.length;

  // User function indices and signatures. Defined functions come after every
  // lazily included runtime group: the included fixed helpers, the wide-slot
  // variants, the borrowed-receiver variants, the text helpers, then the
  // per-arity concat bodies. Only the reachable functions take indices; the
  // dropped ones leave the index space to the functions that remain. The
  // assignment runs BEFORE the runtime bodies generate (see above): the
  // drop hooks' absolute indices are what `rho_drop`'s walk names.
  const userFnBase = runtimeCount;
  keptFuncs.forEach((fn, idx) => {
    funcIndices.set(fn.name, fidx(userFnBase + idx));
    // The parameter ABI: value-struct parameters FLATTEN into their member
    // list (flattenWasmParams — field-declaration order, depth-first), the
    // same order FuncEmitter assigns the group's consecutive wasm locals and
    // call sites push the group's operands. Scalars map as before. The
    // result half is the same mirror (flattenWasmResults): a value-struct
    // result flattens to one wasm result per member — the multi-value ABI —
    // while every other type answers its single width (or none), so a heap
    // struct's signature stays single-result.
    const params = flattenWasmParams(fn.params.map((p) => p.type)).map((w) => valTypeByte(w));
    const results = flattenWasmResults(fn.retType).map((w) => valTypeByte(w));
    funcTypeIndices.push(types.intern(params, results));
  });

  // The drop hooks the runtime may call: `rho_drop`'s disposal walk names one
  // kept user function per Drop struct (guarded per struct — a hook whose
  // struct is only ever built in dead code was not kept and is not called).
  // These are the ONLY user-function targets a runtime body may name; the
  // validation below refuses every other.
  const dropHookTargets = new Set<number>();
  dropHookIndices = new Map<number, number>();
  for (const s of module.structs) {
    if (s.dropFunc === undefined) continue;
    const idx = funcIndices.get(s.dropFunc);
    if (idx !== undefined) {
      dropHookTargets.add(idx);
      dropHookIndices.set(s.typeId, idx);
    }
  }

  // Generate the runtime bodies, in registration order (fixed, wide,
  // borrowed, text, concat), now that every index they can name exists.
  for (const emit of runtimeBodyEmitters) {
    bodies.push(emit());
  }

  // Validation: every call in every included runtime body (fixed helpers,
  // wide/borrowed/text variants, concat bodies — exactly the bodies pushed so
  // far) must land inside the runtime's index span, on an import, or — from
  // the disposal walk — on a drop hook. Any other target past the span names
  // a user function the runtime has no business calling, so it means an
  // inclusion edge was missed and the module would be broken.
  const runtimeNames: string[] = [
    ...usedFixed.map((ord) => runtimeDefs[ord]![0]),
    ...usedWide.map((h) => h.name),
    ...usedBorrow.map((h) => h.name),
    ...usedInlineEnum.map((h) => h.name),
    ...usedHelpers.map((h) => h.name),
    ...sortedShapes.map((key) => `rho_str_concat_n/${key}`),
    ...groupDefs.map((h) => h.name),
  ];
  for (let i = 0; i < runtimeCount; i++) {
    for (const target of scanBodyCalls(bodies[i]!)) {
      const ord = target - importedFuncs;
      if (ord >= runtimeCount && !dropHookTargets.has(target)) {
        throw new Error(
          `internal: runtime helper '${runtimeNames[i]}' calls '${ord >= 0 && ord < runtimeDefs.length ? runtimeDefs[ord]![0] : `#${target}`}', which is not included`,
        );
      }
    }
  }

  // The run-report's allocation attribution (`EmitOptions.counters`): the
  // absolute function indices of the runtime helpers whose bodies can reach
  // an allocation primitive (rho_alloc / rho_raw_alloc). Computed from the
  // included bodies themselves — the same mechanical scan the validation
  // above runs — so the set cannot drift from the bytes: a helper that
  // gains an allocating call joins the set on the next emission. A user
  // function's `call` to one of these bumps its alloc counter at the call
  // site; an object construction (allocStruct & co.) bumps its own.
  const allocatingHelpers = new Set<number>();
  if (countersOn) {
    const posAllocates = new Array<boolean>(runtimeCount).fill(false);
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = 0; i < runtimeCount; i++) {
        if (posAllocates[i]) continue;
        const abs = importedFuncs + i;
        // rt() would throw on an excluded helper — a module that cannot
        // allocate includes neither primitive — so the map is read raw (an
        // excluded ordinal reads -1 and matches no absolute index).
        if (abs === rtMap[FN_RHO_ALLOC] || abs === rtMap[FN_RHO_RAW_ALLOC]) {
          posAllocates[i] = true;
          changed = true;
          continue;
        }
        for (const target of scanBodyCalls(bodies[i]!)) {
          const p = target - importedFuncs;
          if (p >= 0 && p < runtimeCount && posAllocates[p]) {
            posAllocates[i] = true;
            changed = true;
            break;
          }
        }
      }
    }
    for (let i = 0; i < runtimeCount; i++) {
      if (posAllocates[i]) allocatingHelpers.add(importedFuncs + i);
    }
  }

  // User function indices and signatures were assigned above, before the
  // runtime bodies generated (the disposal walk's drop-hook calls name them);
  // `userFnBase` and the keptFuncs numbering live there.
  // The `_start` WASI-command wrapper, the last defined function when the
  // module has a main (the checker guarantees no parameters and an i32, i64
  // or unit return). It is never called from IR, so registering it in
  // `funcIndices` only names it in the `name` section (and keeps a profile
  // stack from showing `wasm-function[N]` for that frame).
  const startOrd = userFnBase + keptFuncs.length;
  if (mainFunc !== undefined) {
    funcTypeIndices.push(types.intern([], []));
    funcIndices.set("_start", fidx(startOrd));
  }

  // Intern every call_indirect signature BEFORE the type section payload is
  // serialized (interning is memoized, so the later lookups during body
  // emission return the same indices).
  for (const fn of keptFuncs) {
    collectIndirectSigs(fn.body, types);
  }

  // Type section
  const typePayload = new ByteWriter();
  typePayload.u32(types.sigs.length);
  for (const sig of types.sigs) {
    typePayload.byte(0x60);
    typePayload.u32(sig.params.length).raw(sig.params);
    typePayload.u32(sig.results.length).raw(sig.results);
  }

  // Import section: module name, function name, kind 0 (function), type index
  const importPayload = new ByteWriter();
  importPayload.u32(imports.length);
  for (const imp of imports) {
    importPayload.name(imp.module).name(imp.name).byte(0x00).u32(imp.typeIndex);
  }

  // Function section: one type index per defined function (imports excluded)
  const funcPayload = new ByteWriter();
  funcPayload.u32(funcTypeIndices.length);
  for (const ti of funcTypeIndices) {
    funcPayload.u32(ti);
  }

  // Table section: the funcref table backing function values (one entry per
  // hoisted closure body / fn-reference thunk), present only when needed.
  // Compacted: slots whose creating code was dropped left with it. A gc
  // build appends the kept Drop hooks: the shape records' hook words hold
  // TABLE SLOTS (the record-driven `call_indirect` needs the function in the
  // table), patched into the shape words before the data segment assembles.
  const table: string[] = keptTable ?? rawTable;
  if (gcEmit && gcShapeInfo !== undefined) {
    // Slot 0 is reserved: a record's hook word of 0 spells "no hook", so no
    // hook may live there. The filler (any kept function — the dispatch
    // never calls it) occupies the slot whenever the rest of the module
    // created no table of its own, and every hook lands at slot 1 up.
    if (table.length === 0) {
      table.push("__rho_live_objects");
    }
    for (const patch of gcShapeInfo.hookPatches) {
      const hookFn = module.structs.find((s) => s.typeId === patch.typeId)?.dropFunc;
      if (hookFn === undefined) continue;
      const idx = funcIndices.get(hookFn);
      if (idx === undefined) continue; // the hook's struct is only built in dead code
      table.push(hookFn);
      gcShapeInfo.words[patch.wordIndex] = table.length - 1;
    }
  }
  let tablePayload: ByteWriter | undefined;
  let elemPayload: ByteWriter | undefined;
  if (table.length > 0) {
    tablePayload = new ByteWriter();
    tablePayload.u32(1); // one table
    tablePayload.byte(REFTYPE_FUNCREF);
    tablePayload.byte(0x00); // limits: minimum only
    tablePayload.u32(table.length);

    // Active element segment filling table 0 starting at slot 0. The MVP
    // segment with flag 0x00 addresses table 0 with funcref items.
    elemPayload = new ByteWriter();
    elemPayload.u32(1); // one segment
    elemPayload.byte(0x00); // active, table 0, funcref items
    elemPayload.byte(OP_I32_CONST).s32(0).byte(OP_END);
    elemPayload.u32(table.length);
    for (const name of table) {
      const idx = funcIndices.get(name);
      if (idx === undefined) {
        throw new Error(`internal: unresolved funcref table entry '${name}'`);
      }
      elemPayload.u32(idx);
    }
  }

  // Memory section: 1 linear memory, initial pages from the build options —
  // the requested count, or the auto-fitted count when the option was omitted
  // (see the resolution at the top of emitWasm). A maximum — given
  // explicitly, or pinned by fixed-size mode — rides the limits flags, so
  // `memory.grow` refuses past it and the allocator's OOM path fires.
  const memPayload = new ByteWriter();
  memPayload.u32(1);
  if (maxPages !== undefined) {
    memPayload.byte(0x01).u32(initialPages).u32(maxPages);
  } else {
    memPayload.byte(0x00).u32(initialPages);
  }

  // Global section: g_heap_ptr (mut i32 = heapStart), g_live_objects (mut i32 = 0),
  // g_trap_offset (mut i32 = 0, the staged source offset a checked access
  // helper's trap path reads), and — with the stack-budget check on — g_stack
  // (mut i32 = 0, the byte counter the prologues charge and the return paths discharge).
  // A gc build appends g_gc_head (the cycle registry's head) and — a
  // collector build — the scratch stack's base/top/cap.
  const gcGlobalCount = gcEmit ? (gcCollectEmit ? 4 : 1) : 0;
  const globalPayload = new ByteWriter();
  globalPayload.u32((stackEmit.on ? 4 : 3) + gcGlobalCount);
  // Global 0: g_heap_ptr
  globalPayload
    .byte(ValType.I32)
    .byte(0x01) // mutable
    .byte(OP_I32_CONST)
    .s32(heapStart)
    .byte(OP_END);
  // Global 1: g_live_objects
  globalPayload
    .byte(ValType.I32)
    .byte(0x01) // mutable
    .byte(OP_I32_CONST)
    .s32(0)
    .byte(OP_END);
  // Global 2: g_trap_offset
  globalPayload
    .byte(ValType.I32)
    .byte(0x01) // mutable
    .byte(OP_I32_CONST)
    .s32(0)
    .byte(OP_END);
  // Global 3: g_stack (stack-budget check on only; see EmitOptions.stackBudget)
  if (stackEmit.on) {
    globalPayload
      .byte(ValType.I32)
      .byte(0x01) // mutable
      .byte(OP_I32_CONST)
      .s32(0)
      .byte(OP_END);
  }
  // The gc globals: g_gc_head (0 = empty registry), then the scratch
  // stack's base (0 = never reserved), top and capacity.
  for (let i = 0; i < gcGlobalCount; i++) {
    globalPayload
      .byte(ValType.I32)
      .byte(0x01) // mutable
      .byte(OP_I32_CONST)
      .s32(0)
      .byte(OP_END);
  }

  // Export section: memory, __rho_live_objects (always included, see the
  // seeding of `called`), main plus its `_start` command wrapper (when main
  // is defined), and every `pub fn` export under its own name. Each entry
  // carries the boundary signature the `rho_abi` section records; a library
  // build — no main — exports only its `pub fns` here, with no `_start` and
  // no WASI imports anywhere in the module. A rich export points at its
  // adapter function, not at the wrapped body.
  const liveObjectsIdx = funcIndices.get("__rho_live_objects")!;
  /**
   * An export's boundary signature, recorded in the `rho_abi` section. The
   * parameter names ride along (ABI v2): the rho source's identifiers for a
   * `pub fn` export, empty strings for the compiler's own plumbing entries —
   * those are never declared, so no name needs recovering.
   */
  type ExportSig = {
    params: RhoAbiValueType[];
    paramNames: string[];
    /** The trailing defaults (v4), parallel to `params`; rows undefined where required. */
    paramDefaults?: (ParamDefault | undefined)[];
    result?: RhoAbiValueType;
  };
  const exports: { name: string; kind: ExportKind; index: number; sig?: ExportSig }[] = [
    {
      name: "memory",
      kind: ExportKind.Memory,
      index: 0,
    },
    {
      name: "__rho_live_objects",
      kind: ExportKind.Func,
      index: liveObjectsIdx,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i32" } },
    },
  ];
  // The rich boundary's host-side pair, exported only when some export needs
  // them: `rho_abi_alloc` hands the host a parameter buffer, `rho_abi_free`
  // — the runtime's own `rho_drop`, exported under its boundary name —
  // releases a host-owned result (the ownership contract lives in
  // wasm/abiwrappers.ts). The section records them like any export, so the
  // generated glue and declarations know they exist (and never declare
  // them). `rho_abi_alloc` pulls `rho_alloc` in through RUNTIME_DEPS;
  // `hasRichBoundary` seeded `rho_drop` for the free side.
  if (hasRichBoundary) {
    exports.push({
      name: "rho_abi_alloc",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_abi_alloc")!,
      sig: {
        params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }],
        paramNames: ["", ""],
        result: { kind: "scalar", name: "i32" },
      },
    });
    exports.push({
      name: "rho_abi_free",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_drop")!,
      sig: { params: [{ kind: "scalar", name: "i32" }], paramNames: [""] },
    });
  }
  if (hasObjBoundary) {
    exports.push({
      name: "rho_abi_alloc_obj",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_abi_alloc_obj")!,
      sig: {
        params: [{ kind: "scalar", name: "i32" }, { kind: "scalar", name: "i32" }],
        paramNames: ["", ""],
        result: { kind: "scalar", name: "i32" },
      },
    });
  }
  // The gc builds' two exports: `rho_gc_collect` (Bacon–Rajan over the
  // registry, answering the cycles freed) and `rho_abi_reset` (drop
  // everything, rewind the allocator, answer the objects dropped). The
  // section records them like any export, so the generated glue and
  // declarations know they exist (and never declare them as API).
  if (gcCollectEmit) {
    exports.push({
      name: "rho_gc_collect",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_gc_collect")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i32" } },
    });
  }
  if (opts?.heapReset === true) {
    exports.push({
      name: "rho_abi_reset",
      kind: ExportKind.Func,
      index: funcIndices.get("rho_abi_reset")!,
      sig: { params: [], paramNames: [], result: { kind: "scalar", name: "i32" } },
    });
  }
  // main and its `_start` wrapper export only in a program build. A library
  // build never reaches here with main reachable unless a pub export's body
  // calls `main()` itself — the guard keeps even that corner a library.
  const mainIdx = libraryBuild ? undefined : funcIndices.get("main");
  if (mainIdx !== undefined) {
    const mainIr = allFuncs.get("main")!;
    // main is checker-restricted to i32, i64 and unit results, so its
    // boundary value is always a scalar (and unit leaves the result off).
    const mainResult =
      mainIr.retType.kind === "prim" && mainIr.retType.name !== "unit"
        ? boundaryAbiValue(mainIr.retType)
        : undefined;
    exports.push({
      name: "main",
      kind: ExportKind.Func,
      index: mainIdx,
      sig: { params: [], paramNames: [], ...(mainResult !== undefined ? { result: mainResult } : {}) },
    });
    exports.push({ name: "_start", kind: ExportKind.Func, index: fidx(startOrd), sig: { params: [], paramNames: [] } });
  }
  for (const fn of keptFuncs) {
    if (fn.exported !== true || fn.name === "main") continue;
    const idx = funcIndices.get(fn.name);
    if (idx === undefined) {
      throw new Error(`internal: exported function '${fn.name}' was dropped by the reachability walk`);
    }
    // The ABI records the boundary values as written (a `byte` or `bool`
    // value rides a wasm i32 but reads back by its own name; a string or a
    // byte buffer reads back by its kind — every export passed the checker's
    // boundary set, so the classifier never misses here). The source
    // parameter names ride along verbatim (ABI v2): an exported `pub fn`'s
    // parameters are user declarations, so each carries its identifier. A
    // trailing default rides its folded constant value (ABI v4): the
    // generated glue fills an omitted JS argument with it.
    const sig: ExportSig = {
      params: fn.params.map((p) => boundaryAbiValue(p.type)!),
      paramNames: fn.params.map((p) => p.name ?? ""),
      ...(fn.paramDefaults !== undefined ? { paramDefaults: fn.paramDefaults } : {}),
    };
    if (fn.wasmRet !== "none") sig.result = boundaryAbiValue(fn.retType)!;
    exports.push({ name: fn.name, kind: ExportKind.Func, index: idx, sig });
  }
  const exportPayload = new ByteWriter();
  exportPayload.u32(exports.length);
  for (const exp of exports) {
    exportPayload.name(exp.name).byte(exp.kind).u32(exp.index);
  }

  // Code section: runtime helpers + user functions (+ the `_start` wrapper).
  // main's prologue clears the trap record, so every entry into the program —
  // direct `main` export or the `_start` wrapper — starts with nothing pending.
  // With the stack-budget check on, each user body is measured after emission:
  // the globals every body may read are all i32 (g_heap_ptr, g_live_objects,
  // g_trap_offset — and g_stack when the check is on), so the scan's push
  // weights need the count, not a lookup table.
  const stackEmitGlobalTypes = stackEmit.on
    ? [ValType.I32, ValType.I32, ValType.I32, ValType.I32]
    : [ValType.I32, ValType.I32, ValType.I32];
  // The module's v128 usage, from the two places it can appear: a type
  // signature (a v128 parameter or result) and the kept function bodies
  // (v128 local slots and 0xFD-prefixed opcodes — FuncEmitter records both).
  // The runtime helpers are scalar, so the kept user functions and the
  // signatures are the whole truth; a dead SIMD function the tree-shaking
  // dropped records nothing.
  let usedV128 = types.sigs.some((s) => s.params.includes(ValType.V128) || s.results.includes(ValType.V128));
  // scanBodyMaxStack walks the bytes for the peak operand-stack depth, the
  // frame size folds that with the frame slots and the fixed overhead, and the
  // prologue/epilogue placeholders are patched in place. The runtime helpers
  // carry no check of their own (they are leaf calls — the budget counts the
  // user frames, exactly what the old call counter counted).
  keptFuncs.forEach((fn, ordinal) => {
    const emitter = new FuncEmitter(
      fn,
      funcIndices,
      types,
      plans.get(fn)!,
      fn.name === "main",
      countersOn ? { base: counterBase, ordinal, allocating: allocatingHelpers } : undefined,
    );
    emitter.allFuncs = allFuncs;
    emitter.runtimeWithResult = runtimeWithResult;
    emitter.concatNArities = concatNArities;
    emitter.slotRemap = slotRemap;
    const body = emitter.emit();
    if (emitter.usesV128) usedV128 = true;
    if (stackEmit.on) {
      const params = flattenWasmParams(fn.params.map((p) => p.type)).map((w) => valTypeByte(w));
      const results = fn.wasmRet === "none" ? [] : [valTypeByte(fn.wasmRet)];
      const sigOfFuncIndex = (target: number): WasmFuncSig => {
        const typeIndex = target < importedFuncs ? imports[target]!.typeIndex : funcTypeIndices[target - importedFuncs]!;
        return types.sigs[typeIndex]!;
      };
      const peakUnits = (() => {
        try {
          return scanBodyMaxStack(
            body,
            params,
            emitter.localTypes,
            stackEmitGlobalTypes,
            results,
            sigOfFuncIndex,
            (typeIndex: number) => types.sigs[typeIndex]!,
          );
        } catch (err) {
          throw new Error(`internal: stack-depth scan failed for function '${fn.name}': ${String(err instanceof Error ? err.message : err)}`);
        }
      })();
      // The debug build's shadow entry rides the charge: TRACE_ENTRY_BYTES
      // per frame, so a depth the budget admits has exactly the memory its
      // shadow stack needs for it — the two features compose (and the
      // measured frames-that-fit law keeps holding, a debug frame being a
      // fixed number of bytes deeper than the release frame of the same
      // function).
      const frameBytes =
        FRAME_FIXED_OVERHEAD_BYTES + 8 * (emitter.frameSlotUnits + peakUnits) + (traceEmit ? TRACE_ENTRY_BYTES : 0);
      if (!Number.isSafeInteger(frameBytes) || frameBytes > 0x7fffffff) {
        throw new Error(`internal: function '${fn.name}' measured a frame of ${frameBytes} bytes, past the s32 range`);
      }
      emitter.patchFrameBytes(frameBytes);
    }
    bodies.push(body);
  });
  if (mainFunc !== undefined) {
    bodies.push(emitStartBody(funcIndices.get("main")!, mainFunc.wasmRet));
  }
  const codePayload = new ByteWriter();
  codePayload.u32(bodies.length);
  for (const body of bodies) {
    codePayload.u32(body.length).raw(body);
  }

  // The build report (`EmitOptions.onReport`): one entry per code-section
  // body, in section order, with the user functions' keep chains. The
  // per-function weight is the encoded entry — LEB size prefix plus body —
  // so the entries plus the one count prefix sum to the payload exactly.
  // Measurement only: nothing here feeds back into the bytes.
  const codeSectionBytes = 1 + u32LebLength(codePayload.bytes.length) + codePayload.bytes.length;
  const reportFunctions: ReportFunction[] = [];
  for (let i = 0; i < runtimeCount; i++) {
    reportFunctions.push({
      kind: "runtime",
      name: runtimeNames[i]!,
      bodyBytes: u32LebLength(bodies[i]!.length) + bodies[i]!.length,
    });
  }
  keptFuncs.forEach((fn, i) => {
    const body = bodies[runtimeCount + i]!;
    reportFunctions.push({
      kind: "user",
      name: fn.name,
      bodyBytes: u32LebLength(body.length) + body.length,
      keptChain: keepChainOf(fn.name),
      ...(fn.declSpan !== undefined ? { declOffset: fn.declSpan.start } : {}),
    });
  });
  if (mainFunc !== undefined) {
    const start = bodies[bodies.length - 1]!;
    reportFunctions.push({
      kind: "start",
      name: "_start",
      bodyBytes: u32LebLength(start.length) + start.length,
    });
  }

  // Assemble module. Sections sit in the order the specification requires.
  const out = new ByteWriter();
  out.raw(WASM_MAGIC).raw(WASM_VERSION);
  out.section(SectionId.Type, typePayload.bytes);
  if (imports.length > 0) {
    out.section(SectionId.Import, importPayload.bytes);
  }
  out.section(SectionId.Function, funcPayload.bytes);
  if (tablePayload !== undefined && elemPayload !== undefined) {
    out.section(SectionId.Table, tablePayload.bytes);
  }
  out.section(SectionId.Memory, memPayload.bytes);
  out.section(SectionId.Global, globalPayload.bytes);
  out.section(SectionId.Export, exportPayload.bytes);
  if (elemPayload !== undefined) {
    out.section(SectionId.Elem, elemPayload.bytes);
  }
  out.section(SectionId.Code, codePayload.bytes);

  // Data section: the string literal pool at STRING_POOL_BASE (only if
  // non-empty), then the entry source path at TRAP_SOURCE_NAME (see ir.ts) —
  // a u32 byte count, then the UTF-8 bytes, so a host reading the trap record
  // can label the location even without the source. A path longer than the
  // region's capacity, or no path at all, emits no segment: the memory
  // zero-initializes, which reads as count 0 (unknown).
  const dataSegments: { addr: number; bytes: number[] }[] = [];
  let dataSectionBytes = 0;
  if (module.stringPool.bytes.length > 0) {
    // The ASCII flag is a compile-time fact for every literal: scan each
    // pool object's bytes and set bit 31 of its capacity word (byte 3 of the
    // little-endian word) exactly when all of them are below 0x80. The
    // rewrite is idempotent, so a second emission of the same module
    // produces the same bytes. Heap copies of literals re-scan in
    // `rho_alloc_string`; the immortals themselves are what interpolation
    // pieces and direct references see.
    for (const entry of module.stringPool.entries.values()) {
      let ascii = true;
      const data = entry.offset + STR_DATA;
      for (let i = 0; i < entry.len; i++) {
        if (module.stringPool.bytes[data + i]! >= 0x80) {
          ascii = false;
          break;
        }
      }
      if (ascii) {
        module.stringPool.bytes[entry.offset + STR_CAP + 3]! |= 0x80;
      }
    }
    dataSegments.push({ addr: STRING_POOL_BASE, bytes: module.stringPool.bytes });
  }
  if (sourcePath !== undefined) {
    const encoded = new TextEncoder().encode(sourcePath);
    if (encoded.length <= TRAP_SOURCE_NAME_CAPACITY) {
      // Fixed-width little-endian byte count first (a host reads one
      // getUint32), then the UTF-8 bytes, no trailing NUL.
      const nameBytes = [
        encoded.length & 0xff,
        (encoded.length >>> 8) & 0xff,
        (encoded.length >>> 16) & 0xff,
        (encoded.length >>> 24) & 0xff,
        ...encoded,
      ];
      dataSegments.push({ addr: TRAP_SOURCE_NAME, bytes: nameBytes });
    }
  }
  // The gc build's shape table (see the registry section): the directory
  // first, then the records — hook words already patched with their
  // funcref-table slots. The base is the 8-aligned reservation the memory
  // layout sized above.
  if (gcShapeInfo !== undefined) {
    const bytes: number[] = [];
    for (const word of gcShapeInfo.words) {
      bytes.push(word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff);
    }
    dataSegments.push({ addr: gcShapesBase, bytes });
  }
  if (dataSegments.length > 0) {
    const dataPayload = new ByteWriter();
    dataPayload.u32(dataSegments.length); // active segments
    for (const seg of dataSegments) {
      dataPayload.byte(0x00); // memory index 0, active
      dataPayload.byte(OP_I32_CONST).s32(seg.addr).byte(OP_END);
      dataPayload.u32(seg.bytes.length).raw(seg.bytes);
    }
    out.section(SectionId.Data, dataPayload.bytes);
    dataSectionBytes = 1 + u32LebLength(dataPayload.bytes.length) + dataPayload.bytes.length;
  }

  // Custom section `name` — the standard name section's profiler subset:
  // the module name (when the caller gave one) and every function's name,
  // imports included, so a profile stack reads `rho_fmt_i32` instead of
  // `wasm-function[42]`. Subsections: id byte, u32 size, contents.
  const namePayload = new ByteWriter();
  {
    if (opts?.moduleName !== undefined) {
      const sub = new ByteWriter();
      sub.name(opts.moduleName);
      namePayload.byte(0x00).u32(sub.bytes.length).raw(sub.bytes);
    }
    // Imports first (indices 0..importedFuncs-1, named as imported — the
    // compiler's WASI/oom shims and the reachable externs' field names), then
    // every defined function sorted by index. The map's entries below
    // importedFuncs are the externs themselves; their names came from the
    // import list already.
    const names: { index: number; name: string }[] = imports.map((imp, i) => ({
      index: i,
      name: imp.name,
    }));
    for (const [name, index] of funcIndices) {
      if (index < importedFuncs) continue;
      names.push({ index, name });
    }
    names.sort((a, b) => a.index - b.index);
    const sub = new ByteWriter();
    sub.u32(names.length);
    for (const entry of names) {
      sub.u32(entry.index).name(entry.name);
    }
    namePayload.byte(0x01).u32(sub.bytes.length).raw(sub.bytes);
  }
  const nameSection = new ByteWriter();
  nameSection.name("name").raw(namePayload.bytes);
  out.section(SectionId.Custom, nameSection.bytes);

  // Custom section `rho_debug` — the instrumented build's step-hook map
  // (`EmitOptions.debug === "full"`, present only when the lowering
  // recorded step sites) and the coverage build's statement map, in one
  // BINARY payload (version 2 — the encoding law the DAP adapter, the
  // playground debugger and `rho test --coverage` read; it replaced the
  // v1 JSON that repeated every step's full locals list, 137 frames for 23
  // kept bodies on the text-and-json probe of 2026-12-20):
  //
  //   u32  version = 2
  //   u32  stringCount; per string: u32 byteLen, UTF-8 bytes — the ONE
  //        string table; names and type spellings ride as indices
  //   s32  regionBase — the shadow region's absolute base (a coverage-only
  //        build spells -1: it has counters but no frames and no region)
  //   byte hasCov; when 1: u32 covBase, u32 stmtCount, per stmt u32 start,
  //        u32 end — slot i owns the counter word `covBase + 4*i`, so a
  //        host that holds only the module bytes maps counters back to
  //        lines per file (in-process hosts read the same map off
  //        `EmitReport.coverage`)
  //   u32  frameCount — frames ONLY for the functions the build KEPT: a
  //        tree-shaken body's frame is dropped, its code is gone and no
  //        stop can ever name it (the ids stay the lowering's, so a stop's
  //        (frame, stmt) pair reads the same either way)
  //   per frame:
  //     u32 id, u32 nameIdx, u32 blockBase — the frame's shadow block as a
  //       byte offset from regionBase
  //     u32 localCount; per local, RECORDED ONCE per frame:
  //       u32 nameIdx, u32 slot (byte offset inside the frame's block),
  //       byte wasm (0 i32 | 1 i64 | 2 f32 | 3 f64), u32 typeIdx,
  //       byte hasCell; when 1: u32 cellOffset
  //       u32 rangeCount; per range u32 firstStep, u32 stepCount — the
  //       run(s) of the frame's step list whose spill names the local;
  //       the steps carry no locals list of their own
  //     u32 stepCount; per step: u32 stmt, u32 start, u32 end (source span)
  //
  // Every integer is unsigned LEB128 except regionBase (signed LEB128).
  // The DAP adapter reads the section to turn a stopped (frame, stmt) pair
  // into locations and variable values; a section-absent module simply
  // carries no hook.
  const covPayload =
    opts?.coverage === true && module.coverage !== undefined && covBase >= 0
      ? { base: covBase, stmts: module.coverage.stmts.map((s) => [s.start, s.end]) }
      : undefined;
  let debugSectionReport: EmitReport["debugSection"] = undefined;
  if (debugInfo !== undefined || covPayload !== undefined) {
    // The frames the build kept: a tree-shaken body's frame is dropped —
    // its code never reached the module, so no stop can name its id.
    const keptFrames = (debugInfo?.frames ?? []).filter((f) => reachable.has(f.name));
    // The one string table: function names, local names and the rho type
    // spellings intern once, in first-use order, and ride as indices.
    const strings: string[] = [];
    const stringIds = new Map<string, number>();
    const intern = (s: string): number => {
      const found = stringIds.get(s);
      if (found !== undefined) return found;
      const id = strings.length;
      strings.push(s);
      stringIds.set(s, id);
      return id;
    };
    for (const f of keptFrames) {
      intern(f.name);
      for (const l of f.locals) {
        intern(l.name);
        intern(l.type);
      }
    }
    const payload = new ByteWriter();
    payload.u32(2); // version
    payload.u32(strings.length);
    for (const s of strings) payload.name(s);
    payload.s32(debugStepBase);
    if (covPayload !== undefined) {
      payload.byte(1).u32(covPayload.base).u32(covPayload.stmts.length);
      for (const span of covPayload.stmts) payload.u32(span[0]!).u32(span[1]!);
    } else {
      payload.byte(0);
    }
    payload.u32(keptFrames.length);
    for (const f of keptFrames) {
      // Each local's live ranges: runs over the frame's step list — the
      // steps whose spill names the local (the lowering records every
      // site's list as a subset of the frame's locals, keyed by the IR
      // local index `stepSlotFor` deduped on).
      const localIndex = new Map<number, number>(f.locals.map((l, i) => [l.local, i]));
      const runs: { first: number; count: number }[][] = f.locals.map(() => []);
      const lastStep: number[] = f.locals.map(() => -1);
      f.steps.forEach((s, si) => {
        for (const l of s.locals) {
          const li = localIndex.get(l.local);
          if (li === undefined) {
            throw new Error(`internal: the step map names a local its frame never recorded (${f.name})`);
          }
          const seen = runs[li]!;
          if (seen.length > 0 && lastStep[li] === si - 1) {
            seen[seen.length - 1]!.count += 1;
          } else {
            seen.push({ first: si, count: 1 });
          }
          lastStep[li] = si;
        }
      });
      payload.u32(f.id).u32(intern(f.name)).u32(f.base);
      payload.u32(f.locals.length);
      for (let li = 0; li < f.locals.length; li++) {
        const l = f.locals[li]!;
        const code = l.wasm === "i32" ? 0 : l.wasm === "i64" ? 1 : l.wasm === "f32" ? 2 : l.wasm === "f64" ? 3 : -1;
        if (code < 0) {
          throw new Error(`internal: the step map records a local of unspillable width '${l.wasm}' (${f.name})`);
        }
        payload.u32(intern(l.name)).u32(l.slot).byte(code).u32(intern(l.type));
        if (l.cellOffset !== undefined) payload.byte(1).u32(l.cellOffset);
        else payload.byte(0);
        const rs = runs[li]!;
        payload.u32(rs.length);
        for (const r of rs) payload.u32(r.first).u32(r.count);
      }
      payload.u32(f.steps.length);
      for (const s of f.steps) payload.u32(s.stmt).u32(s.start).u32(s.end);
    }
    const section = new ByteWriter();
    section.name("rho_debug").raw(payload.bytes);
    out.section(SectionId.Custom, section.bytes);
    // The measurement `rho build --report` prints against the code
    // section: the section's full encoded weight plus the table sizes.
    debugSectionReport = {
      bytes: 1 + u32LebLength(section.bytes.length) + section.bytes.length,
      frames: keptFrames.length,
      locals: keptFrames.reduce((n, f) => n + f.locals.length, 0),
      steps: keptFrames.reduce((n, f) => n + f.steps.length, 0),
    };
  }

  // Custom section `rho_abi` — rho's own metadata block, the glue's first
  // read after instantiation: format version (RHO_ABI_VERSION), compiler
  // version, the module's wasm feature set (v5 — the tiers the code needs,
  // probed by every host before instantiating), then every export with its
  // boundary signature, then every
  // reachable `extern` declaration with its boundary signature keyed
  // by the (module, field) pair the import section carries — a binding
  // generator types the host functions from the module alone. A mismatched
  // glue and module fail loudly here instead of corrupting memory. ABI v2
  // spells each fn parameter's SOURCE NAME (a string right after its VALUE,
  // exports and imports alike — the rho identifiers a declaration generator
  // spells instead of a positional argN; the plumbing entries carry empty
  // strings); earlier versions grew the composite kinds, whose values carry
  // their own shape records
  // (fields/variants with absolute offsets, the object's size and runtime
  // type tag for `rho_abi_alloc_obj`) — recursive, so the writer caps the
  // depth as a self-check: a layout is finite by construction (fields embed
  // by value), and a deeper shape is an internal error, not silent garbage.
  const abiPayload = new ByteWriter();
  const abiValue = (value: RhoAbiValueType, depth = 0): void => {
    if (depth > 64) throw new Error("internal: boundary value shape nests past the section writer's depth cap");
    abiPayload.byte(ABI_VALUE_KIND_CODES[value.kind]);
    if (value.kind === "scalar") {
      abiPayload.name(value.name ?? "");
    } else if (value.kind === "struct") {
      abiPayload.name(value.name).u32(value.size).u32(value.tag).u32(value.fields.length);
      for (const field of value.fields) {
        abiPayload.name(field.name).u32(field.offset);
        abiValue(field.value, depth + 1);
      }
    } else if (value.kind === "enum") {
      abiPayload.name(value.name).u32(value.size).u32(value.tag).u32(value.variants.length);
      for (const variant of value.variants) {
        abiPayload.name(variant.name).u32(variant.payloads.length);
        for (const payload of variant.payloads) {
          abiPayload.u32(payload.offset);
          abiValue(payload.value, depth + 1);
        }
      }
    } else if (value.kind === "option") {
      abiPayload.u32(value.size).u32(value.tag).u32(value.offset);
      abiValue(value.inner, depth + 1);
    } else if (value.kind === "result") {
      abiPayload.u32(value.size).u32(value.tag).u32(value.okOffset).u32(value.errOffset);
      abiValue(value.ok, depth + 1);
      abiValue(value.err, depth + 1);
    }
  };
  abiPayload.u32(RHO_ABI_VERSION);
  abiPayload.name(opts?.compilerVersion ?? "");
  // ABI v5's feature set, before the export table: the wasm feature tiers
  // the module NEEDS — `simd` when the emitted code carries v128 (any
  // spelling of the build's surface gate: the declared-but-unused tier
  // records nothing), plus every reserved tier the build declared, plus
  // every tier the kept functions' `#[requires(...)]` contracts state (a
  // stated requirement must hold at instantiate even when the body's own
  // bytes stay baseline). A baseline module records none, and every host
  // probes the recorded names (tiny per-feature modules under
  // WebAssembly.validate) before instantiating, refusing by name.
  const stated = new Set<string>();
  for (const fn of keptFuncs) {
    for (const feature of fn.requires ?? []) stated.add(feature);
  }
  const recordedFeatures = recordedWasmFeatures(usedV128, opts?.features, [...stated]);
  abiPayload.u32(recordedFeatures.length);
  for (const feature of recordedFeatures) {
    abiPayload.name(feature);
  }
  // ABI v6's capability set: the feature list's tiers plus the built-in
  // host groups among the import table's namespaces, in canonical order —
  // the self-describing "what does this module need" list the capability
  // page and `rho doc --capabilities` read (capabilities.ts).
  const capabilities = recordedCapabilities(
    recordedFeatures,
    keptExterns.map((fn) => fn.extern!.module),
  );
  abiPayload.u32(capabilities.length);
  for (const capability of capabilities) {
    abiPayload.name(capability);
  }
  abiPayload.u32(exports.length);
  const abiDefaultValue = (dflt: ParamDefault): void => {
    if (dflt.kind === "string") {
      abiPayload.byte(1).name(dflt.value);
      return;
    }
    abiPayload.byte(0).name(dflt.name);
    if (typeof dflt.value === "boolean") abiPayload.byte(dflt.value ? 1 : 0);
    else if (typeof dflt.value === "bigint") abiPayload.s64(dflt.value);
    else if (dflt.name === "f32") abiPayload.f32(dflt.value);
    else if (dflt.name === "f64") abiPayload.f64(dflt.value);
    else if (dflt.name === "u32") abiPayload.s32(Number(dflt.value) | 0); // the bit pattern; the reader reads it unsigned
    else abiPayload.s32(dflt.value);
  };
  for (const exp of exports) {
    abiPayload.name(exp.name).byte(exp.kind);
    abiPayload.u32(exp.sig?.params.length ?? 0);
    const names = exp.sig?.paramNames ?? [];
    const defaults = exp.sig?.paramDefaults;
    exp.sig?.params.forEach((p, i) => {
      abiValue(p);
      // ABI v2's per-parameter source name: "" where the producer has none
      // (the plumbing entries), the rho identifier for a pub fn export.
      abiPayload.name(names[i] ?? "");
      // ABI v4's trailing default: a has-default byte, then the folded
      // constant value when set — what the generated glue fills an omitted
      // JS argument with.
      const dflt = defaults?.[i];
      abiPayload.byte(dflt !== undefined ? 1 : 0);
      if (dflt !== undefined) abiDefaultValue(dflt);
    });
    abiPayload.byte(exp.sig?.result !== undefined ? 1 : 0);
    if (exp.sig?.result !== undefined) abiValue(exp.sig.result);
  }
  // The import table: the reachable externs in declaration order — exactly
  // the entries the import section carries (the compiler's WASI/oom shims
  // are the runtime's plumbing, never recorded). Every extern passed the
  // checker's boundary set, so the classifier never misses here; a rich
  // value reads back by its kind, spelling the same borrow/alloc contract
  // the exports' rich rows do (wasm/abiwrappers.ts). Each parameter's
  // source name rides along (ABI v2), the `extern` declaration's own
  // identifier.
  abiPayload.u32(keptExterns.length);
  for (const fn of keptExterns) {
    const ext = fn.extern!;
    abiPayload.name(ext.module).name(ext.name);
    abiPayload.u32(fn.params.length);
    for (const p of fn.params) {
      abiValue(boundaryAbiValue(p.type)!);
      abiPayload.name(p.name ?? "");
    }
    const result = fn.wasmRet === "none" ? undefined : boundaryAbiValue(fn.retType)!;
    abiPayload.byte(result !== undefined ? 1 : 0);
    if (result !== undefined) abiValue(result);
  }
  const abiSection = new ByteWriter();
  abiSection.name("rho_abi").raw(abiPayload.bytes);
  out.section(SectionId.Custom, abiSection.bytes);

  // The report leaves last, over finished bytes: every number in it was
  // read off the section payloads above.
  if (opts?.onReport !== undefined) {
    const moduleBytes = out.bytes.length;
    opts.onReport({
      functions: reportFunctions,
      codeSectionBytes,
      dataSectionBytes,
      moduleBytes,
      stringPoolEntries: module.stringPool.entries.size,
      stringPoolBytes: module.stringPool.bytes.length,
      imports: imports.map((imp) => `${imp.module}.${imp.name}`),
      externsKept: keptExterns.map((fn) => fn.name),
      externsDropped: module.funcs
        .filter((fn) => fn.extern !== undefined && !reachable.has(fn.name))
        .map((fn) => fn.name)
        .sort(),
      dropped: module.funcs
        .filter((fn) => fn.extern === undefined && !reachable.has(fn.name))
        .map((fn) => fn.name)
        .sort(),
      ...(countersOn ? { counters: { base: counterBase, funcs: keptFuncs.map((fn) => fn.name) } } : {}),
      ...(covBase >= 0 && module.coverage !== undefined
        ? { coverage: { base: covBase, stmts: module.coverage.stmts.map((s) => ({ start: s.start, end: s.end })) } }
        : {}),
      ...(debugSectionReport !== undefined ? { debugSection: debugSectionReport } : {}),
    });
  }

  // Compact copy: releases the writer's over-allocated backing buffer and
  // hands the caller exactly the module's bytes.
  return out.bytes.slice();
}
