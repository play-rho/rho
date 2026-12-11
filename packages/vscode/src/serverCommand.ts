/**
 * Where the extension finds the `rho-lsp` language server process. Kept free
 * of the `vscode` module so it can be unit-tested and reused without an
 * extension host.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** How the language server process should be spawned. */
export interface ResolvedServerCommand {
  command: string;
  args: string[];
  /** Electron's `process.execPath` needs ELECTRON_RUN_AS_NODE to run a script as Node. */
  runWithNode: boolean;
}

/**
 * Where to find the language server.
 *
 * - Workspace dev layout: `packages/vscode` sits next to `packages/lsp`, so
 *   the default command runs the sibling build with the extension host's own
 *   Node.js (Electron with ELECTRON_RUN_AS_NODE=1).
 * - Everywhere else (e.g. a globally installed `rho-lsp` CLI): the configured
 *   command name is looked up on PATH unchanged, so a custom `rho.lsp.path`
 *   or explicit arguments are always honored.
 */
export function resolveServerCommand(
  extensionPath: string,
  configuredPath: string,
  configuredArgs: string[],
): ResolvedServerCommand {
  if (configuredPath === "rho-lsp") {
    const siblingServer = path.resolve(
      extensionPath,
      "..",
      "lsp",
      "dist",
      "src",
      "server.js",
    );
    if (fs.existsSync(siblingServer)) {
      return {
        command: process.execPath,
        args: [siblingServer, ...configuredArgs],
        runWithNode: true,
      };
    }
  }
  return { command: configuredPath, args: configuredArgs, runWithNode: false };
}
