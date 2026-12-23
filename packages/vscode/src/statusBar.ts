/**
 * The status bar item showing the rho toolchain state: `rho 0.1.0` when the
 * CLI answers `--version`, and an actionable `$(warning) rho not found`
 * state when it does not (missing on PATH, a bad `rho.cli.path`, a crash).
 * Clicking the healthy item opens the toolchain menu; clicking the failure
 * offers the fixes (the dialog lives in `./cliHelp.js` — the task commands
 * show the same one). The two click commands themselves are registered by
 * the extension's activation, never here: the menu and the help dialog must
 * answer whether or not the status bar setting is on.
 */
import type * as vscode from "vscode";
import { probeVersionCached, type RhoToolchain } from "./toolchain.js";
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
      { label: "$(check) Check Project", action: () => runRhoTask("check") },
      { label: "$(beaker) Run Tests", action: () => runRhoTask("test") },
      { label: "$(play) Run Project", action: () => runRhoTask("run") },
      { label: "$(wand) Format Project", action: () => runRhoTask("fmt") },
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

/** The status bar presentation for a probe result. */
export function statusBarPresentation(state: RhoToolchain): {
  text: string;
  tooltip: string | undefined;
  command: string | undefined;
} {
  if (state.version !== null) {
    return {
      text: `rho ${state.version}`,
      tooltip: `rho toolchain ${state.version}\n\nClick for build, check, test, run, format and language server commands.`,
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
 * The status bar presentation for the language server's degraded latch: the
 * analysis infrastructure failed repeatedly, so diagnostics may be missing
 * for text the server could not check. The item appears only while the
 * latch is on (the caller hides it on the recovery and initial-state
 * notifications), and the click is the restart — the fastest way back to a
 * healthy analysis.
 */
export function degradedPresentation(failures: number): {
  text: string;
  tooltip: string;
  command: string;
} {
  return {
    text: "$(warning) rho analysis degraded",
    tooltip:
      `The rho language server's analysis failed ${failures} time${failures === 1 ? "" : "s"} in a row. ` +
      "Documents it could not check publish no diagnostics (the panel is cleared for them, never kept stale) " +
      "and requests answer from the last good analysis. It recovers on the next successful analysis — or click to restart the language server now.",
    command: "rho.restartServer",
  };
}

/**
 * Owns the status bar item: probes on activation, on `rho.cli.path`
 * changes, and on an interval; re-renders after each probe. The probes go
 * through the shared `probeVersionCached`, so the command handlers answer
 * from the same picture of the toolchain without spawning again.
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

  let rendered: { text: string | undefined; tooltip: string | undefined; command: string | undefined } = {
    text: undefined,
    tooltip: undefined,
    command: undefined,
  };

  const refresh = async (): Promise<void> => {
    const cliPath = vscodeApi.workspace.getConfiguration("rho").get<string>("cli.path", "rho");
    const state = await probeVersionCached(cliPath);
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
