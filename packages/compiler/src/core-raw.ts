/**
 * core.raw — the reserved intrinsic module, embedded in the compiler.
 *
 * The implementation vocabulary's one home: the raw address words, the
 * allocator's own entry points, the trap record's writer, the WASI seam's
 * buffer-address primitive, the container primitives beneath the builtin
 * method surface, and the exit handoff — spelled as rho source the compiler
 * itself carries, and reachable from rho source ONLY through the reserved
 * import spelling `core/raw`. No dependency route, module name, file name
 * or manifest entry grants the bare primitives anywhere else: the checker
 * resolves them only inside this module's own bodies (the loader marks the
 * module it loads from this source, and the gate reads that mark — never a
 * path or a package identity). The official std, a fork, or a user-written
 * library under any route imports the module and implements its surface
/// over the same primitives; the compiler's own bootstrap modules
 * (core.builtins' panic-hook fire path, the core.no_core allocator) import
 * it the same way.
 *
 * The exit handoff (`rawExit`) lowers to the fixed
 * `rho_process.process.procExitHost` host import the embedders bind. The
 * loader marks this module as the intrinsic home, and the merge pins the
 * extern's wasm field and its intrinsic mark — the emitter finds the exit
 * landing by that mark, never by the import name a source spelling would
 * derive, so the host ABI holds whatever module carries the call.
 *
 * The text lives in `core-raw-src.ts`, generated from
 * `packages/core/raw/mod.rho` by `tools/gen-core-builtins.mjs` (the .rho
 * file is the source of truth; the drift pin refuses a stale copy). That
 * split keeps the compiler browser-safe — no filesystem anywhere in this
 * path — and keeps the rho readable as rho in the repo tree.
 */

import { CORE_RAW_MOD_RHO } from "./core-raw-src.js";

/**
 * The reserved import spelling: the one path an import of the intrinsic
 * module may spell. The loader intercepts exactly this path — before any
 * dependency lookup, so a route named `core` can never serve it — and
 * binds it to the module loaded from this source. Anything else under a
 * `core/...` prefix resolves by the ordinary law (a local file or a
 * declared dependency), never here.
 */
export const CORE_RAW_IMPORT_PATH = "core/raw";

/**
 * The module's display path: synthetic, like the builtins entry — no host
 * resolver answers it (dependency displays are absolute, local ones carry
 * the project's own directory), so no project file can deduplicate against
 * it, and no user file can take the intrinsic rights by sitting at a
 * matching path: the rights ride the load's own mark, not the path.
 */
export const CORE_RAW_ENTRY = "core-raw://intrinsic/mod.rho";

/**
 * The core.raw module's source text, as the loader reads it: one file, the
 * directory module's entry.
 */
export const CORE_RAW_FILES: ReadonlyArray<{ path: string; source: string }> = [
  { path: CORE_RAW_ENTRY, source: CORE_RAW_MOD_RHO },
];
