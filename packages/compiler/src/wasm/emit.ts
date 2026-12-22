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
 * - Integer overflow checks (debug builds via `EmitOptions.debug`; a release
 *   build opts in with `EmitOptions.overflow = "trap"`): every source-level
 *   `+`, `-` or `*` on i32/i64 — the lowering stamps those sites with their
 *   operator's span, `isOverflowCheckedBinop` — runs a per-op overflow test
 *   on the wrapped result and traps through `__rho_trap` with kind 9 and the
 *   operator's site, so a silent wrap becomes a located record. Plain
 *   release builds stamp nothing and wrap, and the lowering's own arithmetic
 *   (cursor steps, address registers) never carries the stamp, so it stays
 *   unchecked in every build.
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

// The ABI version constants live in abi.ts, beside the one reader:
// (instantiateRho refuses a module whose section names a different version),
// and host.ts must stay free of the emitter — the landing page's barrel
// import tree-shakes down to the modules it actually uses, and an emitter
// edge out of host.ts drags runtime names into every page that only wanted
// the host shims.

export { emitWasm } from "./emit/module.js";
export type { EmitOptions, EmitReport, ReportFunction } from "./emit/options.js";
export { DEFAULT_STACK_BUDGET } from "./emit/layout.js";
export { instrReadLocals, instrReadsLocal } from "./emit/plan-chain.js";
