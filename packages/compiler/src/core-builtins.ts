/**
 * core.builtins — the builtin method surface as rho source, embedded in the
 * compiler.
 *
 * The placement law (spec/abi.md's who-provides-what table): what the
 * compiler emits calls to is core; what is reachable without an import is
 * core.builtins; what needs an import is std. This module is the second
 * layer: rho source the compiler itself carries, loaded into EVERY compile
 * — project or single file, CLI or browser — the way the runtime's own
 * hand-written wasm bodies are. It needs no dependency registration, no
 * import, no manifest entry: a module that never imports anything still
 * carries it, which is the `std = false` law's other half — std removes the
 * library, never the language's own builtins.
 *
 * The text lives in `core-builtins-src.ts`, generated from
 * `packages/core/builtins/mod.rho` by `tools/gen-core-builtins.mjs` (the
 * .rho file is the source of truth; the drift pin refuses a stale copy).
 * That split keeps the compiler browser-safe — no filesystem anywhere in
 * this path — and keeps the rho readable as rho in the repo tree.
 *
 * TODAY's shape (the honest slice): the module holds the
 * rho-expressible method families (Option/Result combinators, the Array
 * search/end/mutator family) as generic REFERENCE implementations, checked
 * into every compile but called by nothing — every function is generic,
 * nothing monomorphizes, and the reachability walk tree-shakes the module
 * whole, so a build's emitted bytes are unchanged. The hand-written runtime
 * bodies stay the compiled implementation of every method, and the method
 * dispatch (the calls the type checker synthesizes, the inline expansions
 * the lowerer emits) is untouched. spec/internals/core-builtins.md carries
 * the census — which methods rho can spell, which need the raw
 * intrinsics (header reads, raw memory, one-instruction wasm) — and the
 * dispatch-flip plan this module's wiring anticipates: the builtins ride
 * LAST in the composite so every existing file keeps its offset, and the
 * load is keyed on a display path no resolver can answer, so a future flip
 * can address the module's functions without touching the import law.
 */

import { CORE_BUILTINS_MOD_RHO } from "./core-builtins-src.js";
import { CORE_NO_CORE_ENTRY } from "./core-no-core.js";

/**
 * The module's display path: the directory-module shape under the `core`
 * route the ABI chapter reserves (`rho.core` there, `core/builtins` here —
 * the source tree's spelling of the same layer). The path is synthetic: no
 * host resolver answers it (dependency displays are absolute, local ones
 * carry the project's own directory), so the eager load below cannot
 * deduplicate against a project's own file by accident.
 */
export const CORE_BUILTINS_ENTRY = "core/builtins/mod.rho";

/**
 * The core route's reach: the files the raw bootstrap vocabulary (the
 * address primitives, the trap vocabulary, the RC layer's own entry points)
 * resolves in. Two synthetic spellings — the embedded builtins module the
 * loader carries, and the embedded bootstrap module the self-hosting path
 * compiles — plus the runtime package's own source files on disk, which the
 * tools compile standalone by their real paths. The checker consults this
 * through `coreRanges` (composite offsets per file), the core-only law's
 * answer to the std-only law's `stdRanges`.
 */
export function isCoreRoutePath(path: string): boolean {
  return path === CORE_BUILTINS_ENTRY || path === CORE_NO_CORE_ENTRY || path.startsWith("packages/core/");
}

/**
 * The core.builtins module's source text, as the loader reads it: one file,
 * the directory module's entry.
 */
export const CORE_BUILTINS_FILES: ReadonlyArray<{ path: string; source: string }> = [
  { path: CORE_BUILTINS_ENTRY, source: CORE_BUILTINS_MOD_RHO },
];
