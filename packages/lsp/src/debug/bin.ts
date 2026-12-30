#!/usr/bin/env node
/**
 * The `rho-dap` bin entry — deliberately thin, the language server bin's
 * twin (`src/bin.ts`): enable Node's on-disk V8 compile cache before the
 * module graph compiles, then start the DAP server. The dynamic import is
 * the point — a static import chain would compile the graph before the
 * cache call could run — and the call degrades silently where the cache
 * directory is unavailable. The adapter module keeps its own entry gate, so
 * importing it from here never double-starts.
 */

import { enableCompileCache } from "node:module";

enableCompileCache();

const { startDapServer } = await import("./main.js");
startDapServer();
