/**
 * Where the extension finds the `rho-lsp` language server process and the
 * `rho-dap` debug adapter process. Kept free of the `vscode` module so both
 * can be unit-tested and reused without an extension host.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** How the language server (or debug adapter) process should be spawned. */
export interface ResolvedServerCommand {
  command: string;
  args: string[];
  /** Electron's `process.execPath` needs ELECTRON_RUN_AS_NODE to run a script as Node. */
  runWithNode: boolean;
}

/** One server resolution's shared law: the default command name maps to the
 * sibling lsp build in the workspace checkout; any other configured command
 * runs from PATH verbatim. */
function resolveBundledCommand(
  extensionPath: string,
  configuredPath: string,
  configuredArgs: string[],
  sibling: { bin: string; file: string },
): ResolvedServerCommand {
  if (configuredPath === sibling.bin) {
    const siblingJs = path.resolve(extensionPath, "..", "lsp", "dist", "src", sibling.file);
    if (fs.existsSync(siblingJs)) {
      return {
        command: process.execPath,
        args: [siblingJs, ...configuredArgs],
        runWithNode: true,
      };
    }
  }
  return { command: configuredPath, args: configuredArgs, runWithNode: false };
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
  return resolveBundledCommand(extensionPath, configuredPath, configuredArgs, {
    bin: "rho-lsp",
    file: "server.js",
  });
}

/**
 * Where to find the debug adapter — the same two layouts as the language
 * server: the sibling `rho-dap` build under the workspace checkout (run by
 * the extension host's Node.js), or the configured command name on PATH
 * (`rho.dap.path`, default `rho-dap`). VS Code asks for it through the
 * `rho.rhoDapCommand` adapter-executable command (the `debuggers`
 * contribution), which answers exactly this shape.
 */
export function resolveDapCommand(
  extensionPath: string,
  configuredPath: string,
  configuredArgs: string[],
): ResolvedServerCommand {
  return resolveBundledCommand(extensionPath, configuredPath, configuredArgs, {
    bin: "rho-dap",
    file: path.join("debug", "main.js"),
  });
}
