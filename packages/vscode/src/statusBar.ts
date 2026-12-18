/**
 * The status bar item showing the rho toolchain state: `rho 0.1.0` when the
 * CLI answers `--version`, and an actionable `$(warning) rho not found`
 * state when it does not (missing on PATH, a bad `rho.cli.path`, a crash).
 * Clicking the healthy item opens the toolchain menu; clicking the failure
 * offers the fixes.
 */
import type * as vscode from "vscode";
import { probeVersion, type RhoToolchain } from "./toolchain.js";
import { runRhoTask } from "./taskProvider.js";

/** How often the probe re-runs while nothing else changed (10 minutes). */
const PROBE_INTERVAL_MS = 10 * 60 * 1000;

/**
 * The click behavior for a healthy toolchain: the commands a rho developer
 * reaches for, one quick pick.
 */
export async function showToolchainMenu(vscodeApi: typeof import("vscode")): Promise<void> {
  const pick = await vscodeApi.window.showQuickPick(
    [
      { label: "$(package) Build Project", action: () => runRhoTask("build") },
      { label: "$(beaker) Run Tests", action: () => runRhoTask("test") },
      { label: "$(play) Run Project", action: () => runRhoTask("run") },
      {
        label: "$(restart) Restart Language Server",
        action: () => vscodeApi.commands.executeCommand("rho.restartServer"),
      },
    ],
    { placeHolder: "rho toolchain" },
  );
  if (pick !== undefined) {
    await pick.action();
  }
}

/**
 * The click behavior for a failed probe: explain and offer the two fixes —
 * installing the CLI (npm install -g @play-rho/cli) or pointing
 * `rho.cli.path` at it.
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

/** The status bar presentation for a probe result. */
export function statusBarPresentation(state: RhoToolchain): {
  text: string;
  tooltip: string | undefined;
  command: string | undefined;
} {
  if (state.version !== null) {
    return {
      text: `rho ${state.version}`,
      tooltip: `rho toolchain ${state.version}\n\nClick for build, test and language server commands.`,
      command: "rho.showToolchainMenu",
    };
  }
  return {
    text: "$(warning) rho not found",
    tooltip: state.error ?? undefined,
    command: "rho.showInstallHelp",
  };
}

/**
 * Owns the status bar item: probes on activation, on `rho.cli.path`
 * changes, and on an interval; re-renders after each probe.
 */
export function startStatusBar(
  vscodeApi: typeof import("vscode"),
  context: vscode.ExtensionContext,
  output: { appendLine(line: string): void },
): {
  refresh: () => Promise<void>;
  /** The latest rendered presentation (text/tooltip/command), for tests. */
  state: () => { text: string | undefined; tooltip: string | undefined; command: string | undefined };
  dispose: () => void;
} {
  const disabled = {
    refresh: async () => {},
    state: () => ({ text: undefined, tooltip: undefined, command: undefined }),
    dispose: () => {},
  };
  const enabled = vscodeApi.workspace.getConfiguration("rho").get<boolean>("statusBar.enabled", true);
  if (!enabled) {
    return disabled;
  }

  const item = vscodeApi.window.createStatusBarItem(vscodeApi.StatusBarAlignment.Right, 90);
  item.name = "rho toolchain";
  context.subscriptions.push(item);

  let lastError: string | null = null;

  context.subscriptions.push(
    vscodeApi.commands.registerCommand("rho.showToolchainMenu", () => showToolchainMenu(vscodeApi)),
    vscodeApi.commands.registerCommand("rho.showInstallHelp", async () => {
      await showInstallHelp(vscodeApi, lastError ?? "the rho CLI could not be probed");
    }),
  );

  let rendered: { text: string | undefined; tooltip: string | undefined; command: string | undefined } = {
    text: undefined,
    tooltip: undefined,
    command: undefined,
  };

  const refresh = async (): Promise<void> => {
    const cliPath = vscodeApi.workspace.getConfiguration("rho").get<string>("cli.path", "rho");
    const state = await probeVersion(cliPath);
    lastError = state.error;
    const presentation = statusBarPresentation(state);
    rendered = {
      text: presentation.text,
      tooltip: presentation.tooltip,
      command: presentation.command,
    };
    item.text = presentation.text;
    item.tooltip = presentation.tooltip ? new vscodeApi.MarkdownString(presentation.tooltip) : undefined;
    item.command = presentation.command;
    item.show();
    if (state.version !== null) {
      output.appendLine(`rho CLI: ${state.detail ?? state.version} (${cliPath})`);
    } else {
      output.appendLine(`rho CLI probe failed: ${state.error}`);
    }
  };

  void refresh();
  const timer = setInterval(() => void refresh(), PROBE_INTERVAL_MS);
  // The host keeps the extension process alive; a bare interval must never
  // hold it open (matters for headless test hosts, harmless in the editor).
  timer.unref?.();
  const configListener = vscodeApi.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("rho.cli.path")) {
      void refresh();
    }
  });

  return {
    refresh,
    state: () => rendered,
    dispose: () => {
      clearInterval(timer);
      configListener.dispose();
    },
  };
}
