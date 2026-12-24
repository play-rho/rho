/**
 * core.no_core — the bootstrap core as rho source, embedded in the compiler.
 *
 * The placement law's third layer: the allocator itself spelled in rho, over
 * the compiler's reserved intrinsic module (the address wrappers, the trap
 * vocabulary, and the RC layer's own entry points the checker resolves only
 * inside core.raw's own bodies). Where core.builtins rides every compile (the
 * method surface every program reaches), the bootstrap module is carried,
 * not loaded: it exists so a module can be BUILT on it — the self-hosting
 * path compiles this source as its first artifact, and a program whose world
 * is this allocator instantiates from plain JavaScript with an empty import
 * object and nothing rho-specific. Carrying the text here keeps that path
 * browser-safe: no filesystem anywhere in it.
 *
 * The text lives in `core-no-core-src.ts`, generated from
 * `packages/core/no_core/mod.rho` by `tools/gen-core-builtins.mjs` (the .rho
 * file is the source of truth; the drift pin refuses a stale copy). The
 * module's own doc comment carries the laws it keeps — the block, class,
 * state, immortal, release and OOM laws, each the ABI heap chapter's own.
 */

import { CORE_NO_CORE_MOD_RHO } from "./core-no-core-src.js";

/**
 * The module's display path: the directory-module shape under the `core`
 * route, the sibling of the builtins entry. The path is synthetic — no host
 * resolver answers it — so a compile that spells the bootstrap source
 * through this constant cannot deduplicate against a project's own file.
 */
export const CORE_NO_CORE_ENTRY = "core/no_core/mod.rho";

/**
 * The core.no_core module's source text, as the loader reads it: one file,
 * the directory module's entry.
 */
export const CORE_NO_CORE_FILES: ReadonlyArray<{ path: string; source: string }> = [
  { path: CORE_NO_CORE_ENTRY, source: CORE_NO_CORE_MOD_RHO },
];
