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
 * - Call-depth check (on by default; `depthLimit: false` restores the
 *   check-free shape): one mutable global counts the frames every function
 *   prologue pushes and every return path pops; past the limit the prologue
 *   traps with kind 4, naming the entering function's declaration. `main`
 *   and the `pub fn` exports reset the count, so a trapped call cannot
 *   poison re-entry.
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
 * flags) to shape the module's memory and out-of-memory reporting.
 */
export interface EmitOptions {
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
     * The call-depth limit the emitted check enforces, or `false` to emit no
     * check at all. Default 5000.
     *
     * With a limit, the module carries one extra mutable global (g_frame_depth,
     * starting 0). Every function prologue increments it and traps with trap
     * kind 4 (call depth overflow; the record names the limit, the depth
     * reached, and the entering function's declaration offset) when the count
     * passes the limit; every return path decrements it. `main` and every
     * root-module `pub fn` export reset the count to 0 in their prologues —
     * globals persist across calls on the instance contract, so a prior trap
     * (which unwinds without running the decrements) must not poison re-entry.
     * The reset is unconditional because a prologue cannot tell a host entry
     * from an internal call, which means a call chain that passes through an
     * exported function restarts the count — the check bounds the depth of a
     * chain that stays inside ordinary functions.
     *
     * The check bounds CALL DEPTH, not stack bytes: a frame-heavy program can
     * still exhaust the ENGINE's own stack first (Node's wasm stack fits
     * roughly 1,900 ten-local frames), at which point the engine traps on its
     * own before the rho check fires. `depthLimit: false` restores the
     * check-free behavior exactly — no global, no prologue work, and runaway
     * recursion is the engine's stack overflow alone.
     */
    depthLimit?: number | false;
    /**
     * Emit the `debug_assert` checks (default false). With debug off a
     * `debug_assert` call compiles to nothing: its condition was type-checked
     * but is not evaluated, so a debug_assert condition must be side-effect-
     * free to stay meaningful in release builds. Plain `assert` and
     * `unreachable` are unaffected by this option.
     */
    debug?: boolean;
}
import { IrModule } from "../ir.js";
/** The default call-depth limit (`EmitOptions.depthLimit`'s default). */
export declare const DEFAULT_DEPTH_LIMIT = 5000;
/**
 * Emit a complete standard WebAssembly binary for `module`.
 *
 * A module needs no host beyond linear memory unless the program writes output
 * or reads input, in which case it imports `wasi_snapshot_preview1.fd_write`
 * and/or `fd_read`. Every module imports `rho.oom` so its allocator can report
 * a failed memory grow as a clean host error instead of a trap, and a module
 * with a `main` also imports `proc_exit` and exports a `_start` WASI-command
 * wrapper that calls `main` and relays its result to the process exit status,
 * so engines run it like a command.
 */
export declare function emitWasm(module: IrModule, sourcePath?: string, opts?: EmitOptions): Uint8Array;
//# sourceMappingURL=emit.d.ts.map