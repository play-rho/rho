/**
 * The dialog behind a failed rho CLI probe: explain why the toolchain could
 * not be reached and offer the two fixes — installing the CLI (npm install
 * -g @play-rho/cli) or pointing `rho.cli.path` at it. Lived in the status
 * bar module once; the task commands reach for the same dialog when a
 * command would otherwise run into a dead terminal, so it stands alone here
 * (importing neither the status bar nor the task provider in return).
 */
import type * as vscode from "vscode";

/**
 * The click behavior for a failed probe: explain and offer the two fixes.
 * Pinned by tests with a fake VS Code API, like the rest of the status bar
 * presentation.
 */
export async function showInstallHelp(vscodeApi: typeof import("vscode"), reason: string): Promise<void> {
  const install = "Copy install command";
  const settings = "Open rho.cli.path setting";
  const choice = await vscodeApi.window.showErrorMessage(
    `The rho CLI was not found (${reason}). rho build/test tasks and the status bar need it. ` +
      `Install it globally (npm install -g @play-rho/cli) or set "rho.cli.path".`,
    install,
    settings,
  );
  if (choice === install) {
    await vscodeApi.env.clipboard.writeText("npm install -g @play-rho/cli");
    void vscodeApi.window.showInformationMessage("Copied: npm install -g @play-rho/cli");
  } else if (choice === settings) {
    await vscodeApi.commands.executeCommand("workbench.action.openSettings", "rho.cli.path");
  }
}
