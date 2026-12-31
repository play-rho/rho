#!/usr/bin/env node
/**
 * The `rho-dap` bin entry — deliberately thin, the language server bin's
 * twin (`src/bin.ts`): enable Node's on-disk V8 compile cache before the
 * module graph compiles, then start the DAP server. The dynamic import is
 * the point — a static import chain would compile the graph before the
 * cache call could run — and the call degrades silently where the cache
 * directory is unavailable. The adapter module keeps its own entry gate, so
 * importing it from here never double-starts.
 *
 * The bin answers its own faces first: `--help`/`-h` and
 * `--version`/`-v`/`-V` print and exit 0 off the shared `bin-flags` module
 * (whose only import is the compiler's constants entry — a probe of the
 * version or the manual never compiles the server graph). `--stdio` is the
 * documented spelling of the default transport; any other argument prints
 * one warning on stderr — a server's log channel, never the protocol — and
 * the adapter still starts, because a debug client passing a flag this bin
 * does not know must not lose the session.
 */

import { enableCompileCache } from "node:module";

enableCompileCache();

const { binFaceCommand, renderBinHelp, renderBinVersion, renderBinUnknownArgs, isDocumentedArg } = await import(
  "../bin-flags.js"
);

const argv = process.argv.slice(2);
const face = {
  name: "rho-dap",
  summary: [
    "The rho debug adapter: the Debug Adapter Protocol over stdio (Content-Length",
    "framing), launched by the editor's debug launcher. A launch request compiles",
    "the program project-aware and runs the debuggee in a worker thread.",
  ],
  serverNote: "the rho debug adapter",
};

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

const { startDapServer } = await import("./main.js");
startDapServer();
