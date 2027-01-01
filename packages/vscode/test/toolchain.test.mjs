/**
 * The toolchain probe behind the status bar, exercised against real
 * processes: a real `rho --version` through a wrapper script (the same shape
 * an npm-global install takes), a command that exits nonzero, one that
 * prints garbage, one that hangs past its timeout, and one that is missing
 * from disk. The status bar presentation and the click behaviors are pinned
 * against a fake VS Code API.
 *
 * Run `pnpm build` first: the extension is loaded from its build output.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { calibrationReading, SATURATION_LOADAVG_PER_CORE } from "@play-rho/compiler/calibration";

const HERE = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);

/**
 * The toolchain, status bar and task modules are built CommonJS alongside
 * the extension and ask for "vscode" at load. A small stand-in (the same
 * trick `extension.test.mjs` uses) satisfies the imports; the functions
 * under test here take their VS Code API as a parameter or need none.
 */
const fakeVscode = {
  MarkdownString: class MarkdownString {
    constructor(value) {
      this.value = value;
    }
  },
  StatusBarAlignment: { Left: 1, Right: 2 },
  TaskGroup: { Build: { kind: "build" }, Test: { kind: "test" } },
  TaskScope: { Global: 1, Workspace: 2 },
  ShellExecution: class ShellExecution {
    constructor(command, args, options) {
      Object.assign(this, { command, args, options });
    }
  },
  Task: class Task {
    constructor(definition, scope, name, source, execution, problemMatchers) {
      Object.assign(this, { definition, scope, name, source, execution, problemMatchers });
    }
  },
  window: {
    createOutputChannel: () => ({ appendLine: () => undefined, dispose() {} }),
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    showErrorMessage: async () => undefined,
    showInformationMessage: async () => undefined,
    showQuickPick: async () => undefined,
    activeTextEditor: undefined,
  },
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({ get: (_key, fallback) => fallback }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
  commands: {
    registerCommand: () => ({ dispose() {} }),
    executeCommand: async () => undefined,
  },
  tasks: {
    registerTaskProvider: () => ({ dispose() {} }),
    fetchTasks: async () => [],
    executeTask: async () => undefined,
  },
  env: {
    clipboard: { writeText: () => Promise.resolve() },
  },
};

const originalLoad = Module._load;
Module._load = function patched(request, ...rest) {
  return request === "vscode" ? fakeVscode : originalLoad.call(this, request, ...rest);
};

/**
 * The cut leg's standing ceiling, the bound the suite always had: scaling
 * stretches it under load and never shrinks the quiet machine's.
 */
const TIMEOUT_CUT_FLOOR_MS = 1500;

/**
 * Headroom over the measured spawn reference, in the wall pins' own class:
 * load inflates a reading and never deflates it, so a probe that needs more
 * than four times its contemporaneous reference is not this machine's
 * honest speed.
 */
const CUT_HEADROOM = 4;

const { parseVersionOutput, probeVersion, probeVersionCached, versionSpawn } = require("../dist/toolchain.js");
const { statusBarPresentation, startStatusBar, degradedPresentation, showToolchainMenu } = require("../dist/statusBar.js");
const { showInstallHelp } = require("../dist/cliHelp.js");
// The file's tests keep the vscode patch for their lifetime: node --test
// runs this file in its own process, so nothing leaks elsewhere.

/** A tiny POSIX wrapper standing in for an installed rho CLI. */
function makeCliScript(dir, script) {
  const path = join(dir, `rho-${Math.random().toString(36).slice(2)}`);
  writeFileSync(path, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

describe("version parsing", () => {
  it("reads the version out of rho's --version output", () => {
    assert.equal(parseVersionOutput("rho 0.1.0\n"), "0.1.0");
    assert.equal(parseVersionOutput("rho 0.1.0 — WebAssembly-first programming language\n"), "0.1.0");
    assert.equal(parseVersionOutput("rho 9.30.0-beta.1\r\nmore lines"), "9.30.0-beta.1");
  });

  it("rejects output that is not a rho version banner", () => {
    assert.equal(parseVersionOutput(""), null);
    assert.equal(parseVersionOutput("not rho at all\n"), null);
    assert.equal(parseVersionOutput("npm error missing script\n"), null);
  });

  it("spawns the configured CLI with --version", () => {
    assert.deepEqual(versionSpawn("rho"), { command: "rho", args: ["--version"] });
    assert.deepEqual(versionSpawn("/opt/tools/bin/rho"), { command: "/opt/tools/bin/rho", args: ["--version"] });
  });
});

describe("the version probe against real processes", () => {
  const scratch = mkdtempSync(join(tmpdir(), "rho-vscode-toolchain-"));

  it("answers a healthy CLI with its version", async () => {
    const cli = makeCliScript(scratch, 'echo "rho 7.7.7 — probe build"');
    const state = await probeVersion(cli);
    assert.deepEqual(state, { version: "7.7.7", detail: "rho 7.7.7 — probe build", error: null });
  });

  it("answers a missing CLI with an actionable error, never a throw", async () => {
    const state = await probeVersion("/no/such/rho-toolchain-binary");
    assert.equal(state.version, null);
    assert.match(state.error, /ENOENT|not found/);
    assert.equal(state.detail, null);
  });

  it("answers a failing CLI with its exit code and stderr head", async () => {
    const cli = makeCliScript(scratch, 'echo "boom" >&2; exit 3');
    const state = await probeVersion(cli);
    assert.equal(state.version, null);
    assert.match(state.error, /exited with code 3/);
    assert.match(state.error, /boom/);
  });

  it("answers a healthy exit with unparseable output as a failure", async () => {
    const cli = makeCliScript(scratch, "echo nonsense-only");
    const state = await probeVersion(cli);
    assert.equal(state.version, null);
    assert.match(state.error, /no recognizable version/);
  });

  it("gives up on a hanging CLI at its timeout", async (t) => {
    // The cut's ceiling is a wall clock, so the repo's wall-clock law
    // applies: on a uniformly slow machine the reading proves nothing, and
    // the leg skips cleanly (calibration-class — no force flag bypasses
    // it). A merely busy machine keeps the leg, because the ceiling is not
    // a constant: it is the 200 ms budget plus headroom over this machine's
    // own measured spawn shape — the fastest of three healthy probes'
    // spawn-to-answer time — with the standing floor beneath. The regression
    // the pin hunts (a timeout that never fires, a probe that waits the
    // hang out) breaches any multiple of a healthy reference.
    const calibration = calibrationReading();
    if (calibration.verdict === "loaded") {
      t.skip(
        `the machine is uniformly slow right now (calibration kernel ${calibration.observedMs.toFixed(1)}ms vs its quiet reference ${calibration.referenceMs.toFixed(1)}ms — ${calibration.ratio.toFixed(1)}x) — a wall-clock ceiling proves nothing on a misbiased clock, and no force flag bypasses this guard`,
      );
      return;
    }

    const healthy = makeCliScript(scratch, 'echo "rho 7.7.7 — probe build"');
    const spawnMs = [];
    for (let rep = 0; rep < 3; rep++) {
      const t0 = Date.now();
      const probe = await probeVersion(healthy);
      const ms = Date.now() - t0;
      if (probe.version !== null) spawnMs.push(ms);
    }
    if (spawnMs.length === 0) {
      t.skip(
        "no reference probe completed under the current load — the ceiling has no contemporaneous reference to scale off",
      );
      return;
    }
    const ceilingMs = Math.max(TIMEOUT_CUT_FLOOR_MS, 200 + Math.ceil(Math.min(...spawnMs) * CUT_HEADROOM));

    const cli = makeCliScript(scratch, "sleep 2; echo rho 1.0.0");
    const started = Date.now();
    const state = await probeVersion(cli, 200);
    const elapsed = Date.now() - started;
    assert.equal(state.version, null);
    assert.match(state.error, /timed out after 200 ms/);
    if (elapsed >= ceilingMs) {
      // A breach is re-validated against the clock before it may red: a
      // uniformly slow machine or a saturated one (the 1-minute load
      // average over the calibration module's shared bar — the corner the
      // kernel cannot see) skips with both readings named; an honest clock
      // means the bound below is real.
      const reading = calibrationReading();
      const loadavg1m = loadavg()[0];
      const saturationBar = SATURATION_LOADAVG_PER_CORE * availableParallelism();
      if (reading.verdict === "loaded" || loadavg1m >= saturationBar) {
        t.skip(
          `the cut breached its ceiling on a loaded machine (took ${elapsed} ms vs ceiling ${ceilingMs} ms; ` +
            `calibration kernel ${reading.observedMs.toFixed(1)}ms vs its quiet reference ${reading.referenceMs.toFixed(1)}ms — ${reading.ratio.toFixed(1)}x; ` +
            `1-minute load average ${loadavg1m.toFixed(1)} vs the saturation bar ${Math.round(saturationBar)}) ` +
            `— a wall bound proves nothing on a misbiased clock, and no force flag bypasses this guard`,
        );
        return;
      }
    }
    assert.ok(
      elapsed < ceilingMs,
      `the timeout must cut the wait short (took ${elapsed} ms, ceiling ${ceilingMs} ms off a ${Math.round(Math.min(...spawnMs))} ms spawn)`,
    );
  });
});

describe("the cached probe the commands and the status bar share", () => {
  const scratch = mkdtempSync(join(tmpdir(), "rho-vscode-probecache-"));

  /** How many times the traced wrapper actually spawned. */
  const spawnCount = (trace) => (existsSync(trace) ? readFileSync(trace, "utf8").trimEnd().split("\n").length : 0);

  /** A CLI wrapper that appends one line to a trace file per actual spawn. */
  function tracedCli(name, script) {
    const trace = join(scratch, `${name}.trace`);
    const cli = makeCliScript(scratch, `echo spawned >> "${trace}"; ${script}`);
    return { cli, trace };
  }

  it("answers a healthy CLI once and reuses the answer without spawning again", async () => {
    const { cli, trace } = tracedCli("healthy", 'echo "rho 8.1.2 — probe build"');
    const first = await probeVersionCached(cli);
    assert.equal(first.version, "8.1.2");
    assert.equal(spawnCount(trace), 1);
    const second = await probeVersionCached(cli);
    assert.deepEqual(second, first);
    assert.equal(spawnCount(trace), 1, "the second call answers from the cache");
  });

  it("caches a failure too, with the same reason the dialog shows", async () => {
    const { cli, trace } = tracedCli("failing", 'echo "boom" >&2; exit 3');
    const first = await probeVersionCached(cli);
    assert.equal(first.version, null);
    assert.match(first.error, /exited with code 3/);
    assert.equal(spawnCount(trace), 1);
    const second = await probeVersionCached(cli);
    assert.deepEqual(second, first);
    assert.equal(spawnCount(trace), 1, "the failed answer is reused within its short window");
  });

  it("keys the cache by the configured path, so a settings change re-probes", async () => {
    const a = makeCliScript(scratch, 'echo "rho 8.1.3 — probe build"');
    const b = makeCliScript(scratch, 'echo "rho 8.1.4 — probe build"');
    const first = await probeVersionCached(a);
    const other = await probeVersionCached(b);
    assert.equal(first.version, "8.1.3");
    assert.equal(other.version, "8.1.4");
    assert.equal((await probeVersionCached(a)).version, "8.1.3");
  });
});

describe("status bar presentation and click behavior", () => {
  it("shows the version and the toolchain menu when the CLI answers", () => {
    const presentation = statusBarPresentation({ version: "0.1.0", detail: "rho 0.1.0", error: null });
    assert.equal(presentation.text, "rho 0.1.0");
    assert.match(presentation.tooltip, /0\.1\.0/);
    assert.equal(presentation.command, "rho.showToolchainMenu");
  });

  it("shows the warning state with the reason and install help when it does not", () => {
    const presentation = statusBarPresentation({
      version: null,
      detail: null,
      error: "ENOENT: 'rho' was not found",
    });
    assert.equal(presentation.text, "$(warning) rho not found");
    assert.match(presentation.tooltip, /ENOENT/);
    assert.equal(presentation.command, "rho.showInstallHelp");
  });

  it("the install help offers the install command and the settings page", async () => {
    const choices = [];
    let openedSettings = null;
    const localVscode = {
      window: {
        showErrorMessage: async (...options) => {
          choices.push(...options.slice(1));
          return options[1];
        },
        showInformationMessage: async () => undefined,
      },
      env: {
        clipboard: {
          written: [],
          writeText(text) {
            this.written.push(text);
          },
        },
      },
      commands: {
        executeCommand: async (id, arg) => {
          openedSettings = [id, arg];
        },
      },
    };
    await showInstallHelp(localVscode, "ENOENT: 'rho' was not found");
    assert.ok(localVscode.env.clipboard.written[0].includes("npm install -g @play-rho/cli"));
    assert.equal(openedSettings, null, "the install choice does not open settings");

    // Choosing the settings entry instead opens rho.cli.path.
    assert.ok(
      choices.slice(0, 2).includes("Copy install command") &&
        choices.slice(0, 2).includes("Open rho.cli.path setting"),
      "the first message offered both fixes",
    );
    localVscode.window.showErrorMessage = async (...options) => options[2];
    await showInstallHelp(localVscode, "ENOENT: 'rho' was not found");
    assert.deepEqual(openedSettings, ["workbench.action.openSettings", "rho.cli.path"]);

    // The message names the reason and both escape hatches.
    choices.length = 0;
    let message = null;
    localVscode.window.showErrorMessage = async (text) => {
      message = text;
      return undefined; // dismissed without a choice: nothing happens
    };
    await showInstallHelp(localVscode, "timed out after 5000 ms");
    assert.match(message, /timed out after 5000 ms/);
    assert.match(message, /npm install -g @play-rho\/cli/);
    assert.match(message, /"rho\.cli\.path"/);
    assert.deepEqual(
      openedSettings,
      ["workbench.action.openSettings", "rho.cli.path"],
      "a dismissal changes nothing",
    );
  });
});

describe("the live status bar against a fake VS Code", () => {
  it("re-renders from a real probe and updates after a config change", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "rho-vscode-status-"));
    const cli = makeCliScript(scratch, 'echo "rho 4.5.6"');
    try {
      const configValues = { "cli.path": cli };
      const output = { lines: [] };
      const items = [];
      const configListeners = [];
      const subscriptions = [];
      const localVscode = {
        MarkdownString: class MarkdownString {
          constructor(value) {
            this.value = value;
          }
        },
        StatusBarAlignment: { Left: 1, Right: 2 },
        window: {
          createStatusBarItem: () => {
            const item = {
              text: undefined,
              tooltip: undefined,
              command: undefined,
              shown: false,
              show() {
                this.shown = true;
              },
              dispose() {},
            };
            items.push(item);
            return item;
          },
        },
        commands: {
          registered: new Map(),
          registerCommand(id, callback) {
            this.registered.set(id, callback);
            return { dispose() {} };
          },
          executeCommand: async () => undefined,
        },
        workspace: {
          getConfiguration: () => ({
            get: (key, fallback) => (key in configValues ? configValues[key] : fallback),
          }),
          onDidChangeConfiguration: (listener) => {
            configListeners.push(listener);
            return { dispose() {} };
          },
        },
      };

      const statusBar = startStatusBar(localVscode, { subscriptions }, { appendLine: (l) => output.lines.push(l) });
      await statusBar.refresh();

      assert.equal(items[0].text, "rho 4.5.6");
      assert.equal(items[0].command, "rho.showToolchainMenu");
      assert.equal(statusBar.state().text, "rho 4.5.6");
      assert.ok(output.lines.some((line) => line.includes("rho CLI: rho 4.5.6")));
      // The item's two click commands are registered by the extension's
      // activation, never here (the menu must answer with the status bar
      // setting off, too) — that pin lives in extension.test.mjs.

      // Pointing rho.cli.path at a missing binary flips the item to the
      // warning state, with the failure logged for the user.
      configValues["cli.path"] = "/no/such/rho-binary";
      configListeners.forEach((listener) => listener({ affectsConfiguration: (key) => key === "cli.path" }));
      await statusBar.refresh();
      assert.equal(items[0].text, "$(warning) rho not found");
      assert.equal(items[0].command, "rho.showInstallHelp");
      assert.match(statusBar.state().tooltip, /ENOENT|not found/);
      assert.ok(output.lines.some((line) => line.startsWith("rho CLI probe failed:")));

      statusBar.dispose();

      // With the setting off, nothing is created or probed.
      configValues["statusBar.enabled"] = false;
      const before = output.lines.length;
      const off = startStatusBar(localVscode, { subscriptions: [] }, {
        appendLine: (l) => output.lines.push(l),
      });
      await off.refresh();
      assert.equal(off.state().text, undefined);
      assert.equal(output.lines.length, before, "a disabled status bar probes nothing");
      off.dispose();
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe("the degraded-latch presentation", () => {
  it("names the failure count and the restart on the item's face and tooltip", () => {
    const one = degradedPresentation(1);
    assert.equal(one.text, "$(warning) rho analysis degraded");
    assert.match(one.tooltip, /failed 1 time in a row/);
    assert.match(one.tooltip, /publish no diagnostics/);
    assert.equal(one.command, "rho.restartServer", "the click is the restart");
    const many = degradedPresentation(3);
    assert.match(many.tooltip, /failed 3 times in a row/, "the count pluralizes");
    assert.equal(many.text, one.text, "the face is the same whatever the count");
  });
});

describe("the status bar's toolchain menu", () => {
  /** Restore the file's shared fake after a test's mutations. */
  const untouched = {
    quickPick: fakeVscode.window.showQuickPick,
    executeCommand: fakeVscode.commands.executeCommand,
    fetchTasks: fakeVscode.tasks.fetchTasks,
    executeTask: fakeVscode.tasks.executeTask,
    getConfiguration: fakeVscode.workspace.getConfiguration,
    folders: fakeVscode.workspace.workspaceFolders,
  };

  it("dispatches the picked entry to the task or command it names", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "rho-vscode-menu-"));
    const cli = makeCliScript(scratch, 'echo "rho 7.7.7 — menu build"');
    const executed = [];
    const commandsRun = [];
    try {
      // The quick pick answers the entry at the recorded index; a run task
      // needs the workspace folder and the configured CLI the real window
      // would offer.
      let pickIndex = 0;
      fakeVscode.window.showQuickPick = async (entries) => entries[pickIndex];
      fakeVscode.commands.executeCommand = async (id) => {
        commandsRun.push(id);
      };
      fakeVscode.tasks.fetchTasks = async () => [];
      fakeVscode.tasks.executeTask = async (task) => {
        executed.push(task);
      };
      fakeVscode.workspace.getConfiguration = () => ({
        get: (key, fallback) => (key === "cli.path" ? cli : fallback),
      });
      fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: scratch }, name: "menu" }];

      pickIndex = 0; // Build Project
      await showToolchainMenu(fakeVscode);
      assert.equal(executed.length, 1, "the build entry started one task");
      assert.equal(executed[0].definition.command, "build");
      assert.equal(executed[0].execution.command, cli, "the task runs the configured CLI");
      assert.ok(
        executed[0].problemMatchers.includes("$rho"),
        "the task carries the compiler problem matcher",
      );
      assert.equal(commandsRun.length, 0, "the task entries go through the task API, not a command");

      pickIndex = 5; // Restart Language Server
      await showToolchainMenu(fakeVscode);
      assert.deepEqual(commandsRun, ["rho.restartServer"]);
      assert.equal(executed.length, 1, "the restart entry starts no task");

      pickIndex = 1; // Check Project
      await showToolchainMenu(fakeVscode);
      assert.equal(executed.length, 2);
      assert.equal(executed[1].definition.command, "check");

      // A dismissed quick pick runs nothing.
      const tasksBefore = executed.length;
      const commandsBefore = commandsRun.length;
      fakeVscode.window.showQuickPick = async () => undefined;
      await showToolchainMenu(fakeVscode);
      assert.equal(executed.length, tasksBefore, "a dismissal starts no task");
      assert.equal(commandsRun.length, commandsBefore, "a dismissal runs no command");
    } finally {
      fakeVscode.window.showQuickPick = untouched.quickPick;
      fakeVscode.commands.executeCommand = untouched.executeCommand;
      fakeVscode.tasks.fetchTasks = untouched.fetchTasks;
      fakeVscode.tasks.executeTask = untouched.executeTask;
      fakeVscode.workspace.getConfiguration = untouched.getConfiguration;
      fakeVscode.workspace.workspaceFolders = untouched.folders;
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("a task action under a broken CLI refuses with the install dialog, never a dead terminal", async () => {
    const executed = [];
    const dialogs = [];
    const originalError = fakeVscode.window.showErrorMessage;
    try {
      fakeVscode.window.showQuickPick = async (entries) => entries[0]; // Build Project
      fakeVscode.window.showErrorMessage = async (message) => {
        dialogs.push(message);
        return undefined;
      };
      fakeVscode.tasks.executeTask = async (task) => {
        executed.push(task);
      };
      fakeVscode.workspace.getConfiguration = () => ({
        get: (key, fallback) => (key === "cli.path" ? "/no/such/rho-for-menu" : fallback),
      });
      fakeVscode.workspace.workspaceFolders = [{ uri: { fsPath: tmpdir() }, name: "menu" }];
      await showToolchainMenu(fakeVscode);
      assert.equal(executed.length, 0, "a CLI the probe cannot answer runs nothing");
      assert.equal(dialogs.length, 1, "the install dialog explains instead");
      assert.match(dialogs[0], /rho CLI was not found/);
    } finally {
      fakeVscode.window.showQuickPick = untouched.quickPick;
      fakeVscode.window.showErrorMessage = originalError;
      fakeVscode.tasks.executeTask = untouched.executeTask;
      fakeVscode.workspace.getConfiguration = untouched.getConfiguration;
      fakeVscode.workspace.workspaceFolders = untouched.folders;
    }
  });
});
