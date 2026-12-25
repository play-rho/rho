// The emitter's build options and report shapes — EmitOptions, ReportFunction and EmitReport.

import type { WasiSetting } from "../../capabilities.js";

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
   * diagnostic — the gate cannot be defeated by program code), every
   * RESERVED tier it spells is recorded into the module's `rho_abi` section,
   * declaring the run target: hosts probe each recorded feature with
   * `WebAssembly.validate` before instantiating and refuse naming the
   * missing ones (see features.ts — the reserved tiers have no codegen yet,
   * so spelling one is a declaration, not a code change), and `"threads"`
   * — the one opt-in tier with codegen — swaps the module's memory for an
   * IMPORTED shared memory (the host creates the one
   * `WebAssembly.Memory({ initial, maximum, shared: true })` every instance
   * shares), reserves the shared region below the heap, and opens the
   * std/atomic surface; the off build is byte-identical to the plain shape.
   * Unknown names are a compile error naming the known set.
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
   * record with kind 2 — the refused size and the allocation site, which
   * every `rho_alloc` call carries as its third argument — and traps: no
   * import exists, so the module runs on any engine, and a host reads the
   * record from the exported memory after the trap. `"hook"` emits the
   * compiler's own `rho.oom(bytes, site)` import and calls it with the same
   * two facts; the host shim throws `RhoOOM` carrying them, a catchable
   * error instead of a trap. A module that cannot allocate imports nothing
   * in either mode.
   */
  oom?: "trap" | "hook";
  /**
   * The export entries' trap-record reset (default true — the shape every
   * other option spells against): `main` and every `pub fn` export store
   * kind 0 at their prologues, so a clean call after a trap starts with
   * nothing pending and a host that reads the record after the trap, before
   * the recovery entry, sees exactly what the trap wrote (the entry law,
   * spec/abi.md chapter 3). `false` compiles the reset out, for a run shape
   * that calls each entry EXACTLY ONCE per instance and never re-enters
   * after a trap — the CLI's `rho run --workers` pool, where the reset is
   * pure erase-hazard: every instance instantiates against the SAME shared
   * memory, so the record's six cells are global, and a sibling instance's
   * entry-start clear (a plain store the scheduler may land anywhere) can
   * erase a trapped instance's record in the window between its fill and
   * its own host's read — the host then answers the engine's raw trap text
   * instead of the worker's own located failure. With the reset out, the
   * record's only writers within such a run are the fills themselves, so a
   * single trap's record survives until its own host reads it: the read
   * completes or answers nothing (a genuinely unchecked trap), never a torn
   * answer. The fill sites are unchanged — a trapping body writes the same
   * record under both spellings.
   */
  trapRecordReset?: boolean;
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
   * The compiler's version, written into the `rho_abi` custom section's
   * identity record next to the ABI version and the export signatures.
   */
  compilerVersion?: string;
  /**
   * The build identity recorded into the identity record beside the
   * compiler version. Three spellings:
   *
   * - a literal string: recorded verbatim (`--build-id=v2.3.1` or a git
   *   hash) — the value the glue reports and the capability page shows;
   * - `"content"`: the compiler digests the compile's own inputs — the
   *   composite source plus each `define` entry in sorted-key order — with
   *   SHA-256, so builds of the same content share the identifier and any
   *   changed input (source or override) changes it;
   * - `"module-hash"`: the emitter digests every byte the module carries
   *   BEFORE the `rho_abi` section — the digest cannot include the section
   *   that records it (no self-describing fixed point), so it is defined as
   *   the hash of the plain module's other sections, and two builds of the
   *   same inputs hash the same bytes and record the same identifier.
   *
   * Unset (the default, the byte-identity law): the section records the
   * empty string and nothing else moves — `rho run --build-info` prints
   * `none`. The `content` and `module-hash` spellings are reserved words in
   * the CLI's `--build-id` grammar; any other spelling is a literal.
   */
  buildId?: string;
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
   * file:line:col`, the division fault's shape. The overflow checks alone
   * have a release spelling (`overflow: "trap"`, the opt-in that carries no
   * other instrument); everything else here stays debug-only. A plain
   * release build keeps the wasm wrapping contract: no test, no record,
   * byte-identical to the unchecked shape. Arithmetic the lowering
   * introduced itself (loop cursor steps, strength-reduced address
   * registers) never carries the stamp and is never checked in either
   * build. With debug off a `debug_assert` call compiles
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
   * 0 for allocations inside shared runtime helpers; the argument is
   * universal (the failed-grow path files it into the trap record) and this
   * flag adds the table that keeps it per block — and every disposal
   * removes the entry, so the table holds exactly the objects the exit-time leak
   * counter counts. `rho run --leak-report` walks it after `main`
   * returns and prints the histogram (`3 × Node (allocated at main.rho:42)`),
   * resolving each offset against the source it compiled. The state cells the
   * host reads live at the fixed address ALLOC_LOG_STATE_ADDR (ir.ts); the
   * table itself is a bump-reserved open-addressing hash set that grows by
   * doubling. A build without the flag emits no table code — byte-identical
   * to the logged shape minus the put/remove tails, the same
   * law `debug` keeps for its overflow checks.
   */
  allocLog?: boolean;
  /**
   * The release build's overflow-check opt-in (default `"wrap"`): `"trap"`
   * turns the debug builds' i32/i64 `+`/`-`/`*` overflow checks on in a
   * build that carries no other debug instrument — `debug_assert` stays
   * dropped, the shadow call stack stays off, and the module is the release
   * shape everywhere except the functions that carry a source-level
   * arithmetic site, whose bodies grow the per-op test and the kind-9 trap
   * record (`integer overflow at file:line:col`, the debug build's record —
   * see `isOverflowCheckedBinop`). The default keeps the wasm wrapping
   * contract: no test, no record, byte-identical to the unchecked shape.
   * The setting is recorded in the `rho_abi` section's capability list (the
   * `overflow-trap` build-policy name) so the capability page and the bench
   * records see it. Arithmetic the lowering introduced itself (loop cursor
   * steps, strength-reduced address registers) never carries the stamp and
   * is never checked in either spelling.
   */
  overflow?: "wrap" | "trap";
  /**
   * The panic mode: `"abort"` — today's behavior, a trap writes
   * its record and stops the call with no cleanup (the default, and the
   * floor decision's answer until every target engine carries the
   * exception-handling proposal, `lab/results/exception-handling.json`) —
   * or `"unwind"`: a trap and `std/process`'s exit throw the module's tags
   * and unwind through `try_table` landing pads, so every `defer` and every
   * RC drop between the trap and the export boundary runs in reverse order
   * before the host sees the trap. An unwind build emits the
   * `exception-handling` tier's bytes and records the tier (per-byte, like
   * `tail-call`), so every host probes before instantiate and refuses by
   * name; an abort build is byte-identical to the pre-item emitter.
   */
  panic?: "abort" | "unwind";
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
  /**
   * The library build's `[lib.instantiate]` keys (the manifest's table):
   * each names a generic item instantiation compiled into the module
   * without a call site, owning a `$name` door in the section's link
   * record. The check reads it (the seeding) and the emitter reads the
   * doors off the resulting door-keyed functions.
   */
  libInstantiate?: string[];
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
   * Fold every NON-CAPTURING closure creation into a static immortal pool
   * object (default false). A non-capturing closure's 16-byte heap object
   * carries nothing per-instance: the header is inert (a fn value cannot be
   * compared, hashed, shown, serialized or held weakly — the checker refuses
   * every identity read), the capture layout is the shared empty one and the
   * only live word is the funcref-table slot of the hoisted body. The on
   * build therefore emits one immortal pool block per distinct
   * (capture-layout tag, hoisted-body slot) pair below the bump heap — the
   * string-literal pool's law (`IMMORTAL_RC` strong word, an address below
   * `heapStart`) — and folds the creation to `i32.const <pool address>`: no
   * `rho_alloc`, no free-list traffic, no per-instance drop work at the
   * scope-end release (`rho_dup`/`rho_drop`/the weak twins range-check a
   * static immortal out before touching a header, so the counts never move).
   * The value is the FUNCTION's identity: same type, same body, one block.
   * Identity is unobservable (no fn equality or hashing exists to read it),
   * the blocks ride the deterministic kept-function order, and the emitted
   * dispatch is untouched (the slot word at +12 stays what `callIndirect`
   * loads). Capturing closures and trait objects (`allocDyn` — the payload
   * capture is real state) never take the pool: their sites keep today's
   * bytes, so an on build whose program has no non-capturing site is
   * byte-identical to the plain shape. A build without the flag emits no
   * pool, no reservation and no fold — byte-identical to the plain shape,
   * the law `debug`/`allocLog`/`cycleCollector` keep.
   */
  staticClosures?: boolean;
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
  /**
   * The dynamic-core shape (`rho build --lib`): the module
   * does not embed the fixed runtime — every importable helper its inclusion
   * set reaches becomes an IMPORT under the `rho.core` key (module
   * `rho.core`, field = the registry name), the four runtime globals import
   * the same way in their fixed index order (so the emitter's global-index
   * constants hold unchanged), and the linear memory is an import too (the
   * core instance exports it). The module-shaped helpers stay embedded (they
   * dispatch on this module's own type tags and call its own drop hooks and
   * funcref table — a shared instance could not serve them), still calling
   * the imported surface. The static data relocates to `poolBase` (the
   * dynamic layout's reserve law) and the module carries no name section
   * unless `names` is set — the release-artifact law.
   *
   * The shape composes with the default release build only: the gc flags,
   * threads, the hook-OOM import, the alloc log, the debug/coverage/counter
   * instrumentation and the static-closure pool each change the runtime's
   * bodies or state in ways the shared core cannot match, so a build that
   * combines any of them with this flag is refused at compile time naming
   * the law. `library` is the natural sibling (a library's API is its pub
   * exports) but is not forced: the flag decides the runtime's shape, not
   * the reachability roots.
   */
  dynamicCore?: boolean;
  /**
   * The core-provider shape: the build EXPORTS the shared core's surface so
   * a dynamic module can load against it — every module-independent fixed
   * runtime helper the registry defines (all of them, regardless of what the
   * build's own program reaches), the four runtime globals under their
   * registry names, the linear memory (every module's export), and
   * `__rho_core_version() -> i64` (the toolchain's version pair packed
   * major-high/minor-low, the identity the loader checks the module's
   * requirement against, spec/abi.md chapter 1). The build keeps
   * its own program's shape exactly as a static build's (its own inclusion
   * set, its own module-shaped helpers embedded) and additionally reserves
   * the dynamic window: its bump heap starts at `DYNAMIC_POOL_BASE`, leaving
   * [4096, DYNAMIC_POOL_BASE) to its own static data — a build whose data
   * outgrows the reserve is refused naming the law. The provider must be a
   * default release build (the same refusals as `dynamicCore`): the exported
   * bodies ARE the core, and an instrumented variant would export a core a
   * default dynamic module cannot match. The source-name segment is skipped
   * (the dynamic module instantiated later owns that slot) and `poolBase`
   * stays the plain 4096.
   */
  coreProvider?: boolean;
  /**
   * Emit the standard `name` custom section (default true). The release
   * artifact law for the dynamic library shape strips it — a shipped
   * `<name>.wasm` carries no function names — and `rho build --lib --names`
   * keeps it for profilers. Every other build keeps today's law: the name
   * section is always present.
   */
  names?: boolean;
  /**
   * The static data's base address (default STRING_POOL_BASE, 4096): where
   * the string-literal pool sits and where the bump-heap layout starts. The
   * dynamic shape relocates a module's pool to DYNAMIC_POOL_BASE (the value
   * rides `rho build --lib`'s dynamic build) so a core instance's own static
   * data at the plain base never collides with it in the shared linear
   * memory. The number threads through the lowering (every literal address
   * the IR bakes) and the emitter (the data segment, the heap-start layout)
   * as one value — a build whose two sides disagree is impossible by
   * construction because `compile` passes the option to both.
   */
  poolBase?: number;
  /**
   * The run/test exit check's opt-out, recorded into the module's `rho_abi`
   * section (default false): true writes the `allow-leaks` name into the
   * section's capability list — the module's own statement that its build is
   * ALLOWED to leave heap objects alive at exit (a daemon that never drops
   * its state, a fixture that leaks on purpose) — and a conforming host
   * reads the record and skips the exit check it would otherwise fail the
   * module with. The flag shapes no emitted byte beyond the recorded name:
   * the leak counter, the allocation machinery and every other instrument
   * compile exactly as the plain shape, so turning the opt-out on or off
   * changes the module's self-description alone. Absent (the default): the
   * module records nothing and every host's exit check applies.
   */
  allowLeaks?: boolean;
  /**
   * The boundary's wire form (`[abi] canonical = "flat" | "off"`, default
   * "off"): "flat" puts a thunk door in front of every root-module export —
   * a flat scalar struct and a boxed enum's scalar slots cross as multi-value
   * wasm (at most 16 slots; beyond, the pointer form), and the thunk
   * validates the crossing in wasm BEFORE the body runs: variant tags, the
   * narrow scalars' ranges, and every rich parameter's span (the kind-13
   * "invalid boundary span" record — the deterministic trap; the heap form's
   * JS-path refusals have their exact wasm twin here). "off" (the default)
   * emits the heap form byte-for-byte: no thunk, no policy row, every
   * composite crossing the pointer it always was. The flat modules record
   * the `canonical-flat` build policy so an older host refuses the module
   * naming the setting instead of calling the flat wire with the heap
   * convention.
   */
  canonical?: "off" | "flat";
  /**
   * The component face (`[build] component = true` / `rho build
   * --component`): the build targets the WebAssembly component model, and
   * the section's export table records the THROW-face Results' arms — a
   * `-> Result[unit, E]` export records `{ok: unit scalar, err: E}` where
   * the JavaScript throw face records no row at all. The rows are what the
   * WIT world generator reads, so the component face's `result<_, E>`
   * spelling cannot silently swallow the Err arm. Shapes no emitted byte
   * beyond the section's own rows: the code, the adapters and the flat
   * boundary compile exactly as the plain build.
   */
  component?: boolean;
  /**
   * The component face's WIT identity (with `component`): the package id
   * (`namespace:package@major.minor.0`) and the interface's kebab name the
   * core export names spell — `<packageId>/<interface>#<kebab-fn>` is the
   * core export wit-component matches a world function against, and the
   * post-return names ride the kebab (`cabi_post_return_<kebab>`). The
   * command face spells wasi's own (`wasi:cli@0.2.0` / `run`), with
   * `componentMainName` naming the program entry's door (`run`).
   */
  componentPackageId?: string;
  componentInterface?: string;
  componentMainName?: string;
  /**
   * Build-time constant overrides: `const NAME: T = …;` declarations whose
   * initializer the BUILD supplies, keyed by the constant's (merged) name,
   * valued by the raw text the host spells — the CLI's `--set NAME=value`,
   * the manifest's `[build.define] NAME = "value"`, a bundler plugin's
   * `define`. The checker parses each value against the constant's declared
   * type at compile time: an int, float or bool constant takes the matching
   * literal spelling, a string constant takes the text verbatim, and a
   * mismatch is a compile error naming both the constant and the value
   * (E0233); an override naming a constant the source does not declare is a
   * warning (W0213). The overridden initializer is the synthesized literal —
   * both const families (the source-inlined scalar literal and the folded
   * aggregate/expression family) read it, so every use site sees the build's
   * value and the module stays deterministic: the defines are identity
   * inputs, and two builds of one source with the same defines are
   * byte-identical. Absent: every constant keeps its source initializer.
   */
  define?: Record<string, string>;
  /**
   * The build's target (the manifest's `[host].target`; default `"wasm"`):
   * the plain engine target, or one of the JS hosts (`browser`, `node`) the
   * `#[cfg(target(…))]` arms select against. The selection itself is the
   * check stage's work (the driver reads the same option); the emitter's
   * part is the record: a SPELLED target writes its build-policy name
   * (`target-browser`) into the `rho_abi` section's capability list, so
   * every host that reads the module sees which arm of every target group
   * compiled. The default target records nothing — a build that names no
   * `[host].target` stays byte-identical to the shape before the vocabulary
   * existed. Unknown names are a compile error naming the known set.
   */
  target?: string;
  /**
   * The build's host surface, spelled as the manifest's `[host]` table
   * (`host = { wasi: "none" }` is `[host] wasi = "none"`). Today one key:
   * `wasi` — the WASI preview1 tiers the module's host offers, one of
   * `none | streams | fs | full` (capabilities.ts's `WASI_SETTINGS`). The
   * checker enforces the named surface at every need: a `print`/`readLine`
   * call, a status-returning `main` (its `_start` wrapper imports
   * `proc_exit`), a `wasi_snapshot_preview1` extern declaration — anything
   * whose tier the setting withholds refuses with E0238, naming the
   * setting, so a module built under `none` instantiates from the empty
   * import object and a module built under `streams` never carries an fs
   * import. The emitter's capability recording reads the same need: the
   * section's capability list records the tiers the import section carries,
   * fixed imports included. Absent (the default): `full`, byte-identical to
   * the shape before the key existed.
   */
  host?: { wasi?: WasiSetting };
  /**
   * The comptime evaluation's budgets (`[build.comptime]` in rho.toml): the
   * ceilings one `const NAME: T = comptime f(args);` evaluation may spend —
   * `maxSteps` over the evaluator's statement/expression steps and
   * `maxDepth` over its call frames. The checker enforces them where the
   * evaluation runs; exceeding either refuses with E0240 naming the budget
   * and the raise. Absent: the defaults the checker states (4,000,000
   * steps, 128 frames) — the std range tables build well inside them.
   */
  comptime?: { maxSteps?: number; maxDepth?: number };
  /**
   * The source map (`build.sourcemap`): `"external"` writes the module's
   * `sourceMappingURL` custom section pointing at the map file the caller
   * writes beside the artifact (`<name>.wasm.map`), `"embedded"` points the
   * section at a `data:` URL carrying the whole map — one file, DevTools
   * included. Code generation is UNCHANGED in both spellings: the map rides
   * the emitter's own collection (the statement-boundary stamps the
   * lowering left are zero-code markers), the only byte difference is the
   * appended custom section, and a build without the option is byte-identical
   * to the plain shape. The map is Source Map v3 in the wasm debugging
   * dialect the browsers' debuggers consume: one map per module, every
   * mapping on generated line 0, the generated column the mapping
   * instruction's MODULE byte offset, the original side the site's
   * `file:line:column` (composite coordinates resolved against
   * `sourceFiles`), `sourcesContent` embedded. Independent of `debug` — a
   * release build with a map and a debug build with a map are both legal,
   * and the debug build's instruments compose (the stamps ride the same IR).
   * The finished map's JSON reaches the caller through `onSourceMap` — the CLI
   * writes it beside the artifact, the bundler plugins emit it, the
   * playground hands it to its error panel.
   */
  sourcemap?: "external" | "embedded";
  /**
   * What the map's `sources` carry (`build.sourcemap-sources`): `"embed"`
   * (the default) writes each source's display path as the caller knows it
   * and embeds its full text in `sourcesContent` — the Sources panel shows
   * the `.rho` file without a fetch. `"paths"` is the publishable spelling:
   * the `sources` entries are the paths relative to the caller's
   * `sourcemapSourcesRoot` (the package root, so a shipped map names
   * `src/main.rho`, never an absolute or machine-shaped path) and the JSON
   * OMITS `sourcesContent` entirely — the map locates the code against
   * files the package already ships. Code generation and the mappings are
   * byte-identical between the two; only the JSON's `sources` spelling and
   * the content field differ. Absent: `"embed"`.
   */
  sourcemapSources?: "embed" | "paths";
  /**
   * The `sourceMappingURL` custom section's URL for the `"external"`
   * spelling — what the section's payload spells, resolved by the debugger
   * against the wasm's own URL. The caller names it (`out.wasm.map` beside
   * `out.wasm`, a bundler's emitted asset name); `compile` derives a
   * `<module-name>.wasm.map` default from the module's name when the caller
   * leaves it unset. Unused for `"embedded"` (the section carries the
   * data URL itself).
   */
  sourcemapUrl?: string;
  /**
   * The composite source's files for the map's `sources` and
   * `sourcesContent` — the root file first (base 0), each imported file at
   * its composite offset, exactly `compileProject`'s module list. A
   * source-map build without the table cannot name a source: the map then
   * carries no sources and no original sides (the section still rides).
   * Single-file callers pass one file.
   */
  sourceFiles?: { path: string; base: number; source: string }[];
  /**
   * The finished map's sink: called once with the Source Map v3 JSON after
   * the module's bytes are complete, exactly `onReport`'s shape — a
   * measurement-and-artifact channel that changes no emitted byte. Absent:
   * the map is built and its section rides, but the JSON goes nowhere.
   */
  onSourceMap?: (map: string) => void;
  /**
   * The threads build's shared-region size in bytes (the manifest's
   * `shared-region-bytes` key; default SHARED_REGION_BYTES, 4096). The
   * region is the fixed, immortal, zero-initialized block reserved below
   * the heap start that std/atomic's `regionBase()` answers — the raw
   * words a program exchanges across the worker pool. The default holds
   * the proofs and the coordination cells; a data-parallel
   * program whose chunks or cells outgrow 4 KiB spells a larger region
   * with this knob instead of moving chunk by chunk. An 8-aligned
   * integer of at least 16 bytes (16 keeps std/parallel's coordination
   * block — the sixteen bytes below its `dataBase()` — addressable);
   * anything else refuses at compile time naming the constraint. The
   * reservation is static data: a larger region moves `heapStart` up and
   * the initial memory auto-fits over it, so a region past the wasm
   * memory limits refuses through the ordinary layout error naming the
   * page count. Spelled WITHOUT the `threads` feature is refused too —
   * the region exists only in a threads build, and a knob that silently
   * did nothing would be a typo wearing a name. A threads build without
   * the key keeps the 4096-byte default byte-identically.
   */
  sharedRegionBytes?: number;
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

/** One data section block's line of the build report (see `EmitReport`). */
export interface ReportDataBlock {
  /** The block's kind: which builder produced the segment. */
  kind: "string pool" | "constant pool" | "closure pool" | "source name" | "gc shapes";
  /** The segment's linear-memory address. */
  addr: number;
  /** The segment's payload bytes (the section also spends its own framing). */
  bytes: number;
  /**
   * The kept functions that root the block — the chain of reasons an item
   * was kept starts at one of them. A string-pool run names the functions
   * whose bodies mention its literals (a literal kept by a live aggregate
   * constant names that constant's mentioning function); a constant-pool
   * run names the functions whose bodies mention its objects; a closure
   * pool names the functions creating its sites. A block no function roots
   * (the source name, a gc build's shape table) names none — the build's
   * own law keeps it, not a reachability edge.
   */
  roots: string[];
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
  /**
   * Distinct string literals and their total weight in the static data —
   * the EMITTED ones: the string pool prunes with the tree shaking (item
   * 104's reachability walk), so a dropped function's literals leave the
   * section and these answer what the binary actually carries. The
   * lowering's whole-pool weight rides `stringPoolPruned` when it differs.
   */
  stringPoolEntries: number;
  stringPoolBytes: number;
  /**
   * What the tree shaking pruned out of the string pool: the dropped
   * literals' count and byte weight (the pool's reservation below
   * `heapStart` keeps its upper bound — the pruned tail stays zero memory).
   * Absent when every interned literal stayed live.
   */
  stringPoolPruned?: { entries: number; bytes: number };
  /**
   * The data section's blocks, in section order, with the kept functions
   * that root each — the size analyzer's per-data-block view (`rho
   * build --report=why:<symbol>` follows a block's roots to the same
   * keep chains the functions carry). Every build reports the list; a
   * module without a data section carries none.
   */
  dataBlocks: ReportDataBlock[];
  /**
   * The aggregate-constant pool's total weight when the program mentions at
   * least one heap-shaped `const` (an `Array`, a heap struct or tuple, a
   * boxed enum): the one static segment those objects ride, 8-aligned above
   * the string pool. Absent on every other build.
   */
  constPoolBytes?: number;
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
  /**
   * The core version pair this build's section records (the `rho_abi` v8
   * fields): the toolchain major.minor identity a dynamic module's loader
   * checks the offered core instance against. Every build records one — the
   * pair is the toolchain's own, not a mode switch.
   */
  coreVersion: { major: number; minor: number };
  /**
   * The module's heap start: the byte address the bump allocator begins at
   * (its own `heapStart` layout fact — the static data's end, 16-aligned).
   * For a dynamic module this is the number the loader patches the core
   * instance's `g_heap_ptr` global to, so the shared heap begins above the
   * module's relocated static data.
   */
  heapStart: number;
}
