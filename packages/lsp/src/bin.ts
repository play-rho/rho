#!/usr/bin/env node
/**
 * The `rho-lsp` bin entry — deliberately thin. Its whole job is enabling
 * Node's on-disk V8 compile cache (`module.enableCompileCache()`) before
 * the module graph compiles, then starting the stdio server. The graph is
 * the compiler's ~500-file ESM tree, and a fresh session's startup read
 * 116 ms with the cache cold versus 78 ms warm (median,
 * lab/results/perfsurvey-startup.json) — a session pays it once, but a
 * host that restarts the server pays it every time.
 *
 * The dynamic import is the point: a static import chain would compile the
 * graph before this module's body — and the cache call — could run. The
 * call degrades silently where the cache directory is unavailable
 * (`enableCompileCache` returns a status object, never throws) and defers
 * to `NODE_COMPILE_CACHE` when the environment set one. The server module
 * keeps its own entry gate, so importing it from here never double-starts.
 */

import { enableCompileCache } from "node:module";

enableCompileCache();

const { startStdioServer } = await import("./server.js");
startStdioServer();
