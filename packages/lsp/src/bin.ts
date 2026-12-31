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
 *
 * The bin answers its own faces first: `--help`/`-h` and
 * `--version`/`-v`/`-V` print and exit 0 off the shared `bin-flags` module
 * (whose only import is the compiler's constants entry — a probe of the
 * version or the manual never compiles the server graph). `--stdio` is the
 * documented spelling of the default transport; any other argument prints
 * one warning on stderr — a server's log channel, never the protocol — and
 * the server still starts, because an editor passing a flag this bin does
 * not know must not lose the session.
 */

import { enableCompileCache } from "node:module";

enableCompileCache();

const { binFaceCommand, renderBinHelp, renderBinVersion, renderBinUnknownArgs, isDocumentedArg } = await import(
  "./bin-flags.js"
);

const argv = process.argv.slice(2);
const face = { name: "rho-lsp", summary: ["The rho language server: JSON-RPC on stdio — diagnostics, hover, completions, go-to-definition, rename, formatting, semantic tokens, inlay hints, quick fixes. Editors launch this executable; the rho VS Code extension finds it on PATH or through `rho.lsp.path`."], serverNote: "the rho language server" };

const command = binFaceCommand(argv);
if (command === "help") {
  console.log(renderBinHelp(face));
  process.exit(0);
}
if (command === "version") {
  console.log(renderBinVersion(face));
  process.exit(0);
}

const unknown = argv.filter((a) => !isDocumentedArg(a));
if (unknown.length > 0) {
  console.error(renderBinUnknownArgs(face, unknown));
}

const { startStdioServer } = await import("./server.js");
startStdioServer();
