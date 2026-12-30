#!/usr/bin/env node
/**
 * The `rho` bin entry — deliberately thin. Its whole job is enabling Node's
 * on-disk V8 compile cache (`module.enableCompileCache()`) BEFORE the module
 * graph compiles, then loading the CLI itself (`cli-impl.ts`).
 *
 * The graph is the compiler's ~500-file ESM tree; V8 re-parses and re-compiles
 * it on every invocation, and the profile reads that load as the largest item
 * of a fresh process's startup (~30 ms of a warm `rho --version`, ~45 ms of a
 * warm `rho check` — lab/results/perfsurvey-startup.json). The compile cache
 * turns the re-parse into a cache read: the same probes read 0.87x on
 * `rho --version` and 0.74x on `rho check` with the cache warm. The dynamic
 * import below is the point of the split: a static import chain would compile
 * the graph before this module's body — and the cache call — could run.
 *
 * The call degrades silently on a filesystem that refuses the cache
 * directory (`enableCompileCache` returns a status object, never throws), and
 * it defers to `NODE_COMPILE_CACHE` when the environment set one, per the
 * API's own precedence. Entries key on the source text, so a stale cache
 * after a compiler rebuild is a miss, never wrong bytes — the same law the
 * project compile cache (`cache.ts`) states for its own identity hash.
 */

import { realpathSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { isMainThread } from "node:worker_threads";
import { pathToFileURL } from "node:url";

enableCompileCache();

// The command runs only when this file IS the entry script. Hosts that
// import the built CLI as a module must not re-enter argv parsing, which is
// why the entry check goes through the realpath — a bin shim's symlinked
// path must still match.
if (isMainThread && process.argv[1] !== undefined) {
  let entry: string | undefined;
  try {
    entry = pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    entry = undefined;
  }
  if (entry === import.meta.url) {
    const { runCommand } = await import("./cli-impl.js");
    await runCommand();
  }
}
