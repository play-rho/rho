/**
 * The Testing panel: a `TestController` over `rho test --list`, so the
 * editor's test browser lists every `*.test.rho` the CLI finds, Run plays
 * each file's `rho test <file>` with the output streamed into the run, and
 * Debug launches the file under the `rho` debugger (rho-dap, the
 * instrumented build). One item per test file — the CLI's `--list` names
 * files, not cases — with the file's URI attached so the panel's
 * Ctrl+Click opens it.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import * as vscode from "vscode";
import { cliPathOf } from "./taskProvider.js";

/**
 * The `rho test --list` answer: one relative test-file path per line.
 * Blank lines are skipped; anything else the CLI prints (a banner, a
 * warning) cannot be a path and is dropped by the same rule.
 */
export function parseTestFileList(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * The message a failed test file carries in the panel: the ✘ verdict lines
 * and compile errors the CLI printed (the substance), then the stderr tail
 * and the exit status (the context). Full output streams into the run —
 * this is the digest the Results view shows.
 */
export function failureSummary(stdout: string, stderr: string, exitCode: number | null): string {
  const out = stdout.split(/\r?\n/);
  const verdicts = out.filter((line) => line.startsWith("✘") || /\berror\b/i.test(line));
  const chosen = (verdicts.length > 0 ? verdicts : out.filter((line) => line.trim().length > 0)).slice(-6);
  const errLines = stderr.trim().length > 0 ? stderr.trim().split(/\r?\n/).slice(-4) : [];
  const parts = [...chosen, ...errLines];
  parts.push(exitCode === null ? "the test run was cancelled" : `exit ${exitCode}`);
  return parts.join("\n");
}

/** Where one item's file lives: its folder (the spawn's cwd) and the path
 * spelling the CLI takes, relative to that folder. */
interface TestFileLocation {
  folderPath: string;
  relPath: string;
}

export class RhoTestPanel implements vscode.Disposable {
  private readonly controller: vscode.TestController;
  private readonly channel: vscode.OutputChannel;
  private readonly subscriptions: vscode.Disposable[] = [];
  /** Each item's file location, keyed by the item's id (its URI string). */
  private readonly locations = new Map<string, TestFileLocation>();
  /** The live test-file processes; dispose kills what a dispose interrupts. */
  private readonly running = new Set<ChildProcess>();

  constructor() {
    this.channel = vscode.window.createOutputChannel("rho Tests");
    this.controller = vscode.tests.createTestController("rho", "rho");
    // The refresh button (and the file watcher below): `rho test --list`
    // against every workspace folder, the answer synced into the items.
    this.controller.refreshHandler = () => this.discover();
    const runProfile = this.controller.createRunProfile(
      "Run",
      vscode.TestRunProfileKind.Run,
      (request, token) => this.runTests(request, token),
      true,
    );
    const debugProfile = this.controller.createRunProfile(
      "Debug",
      vscode.TestRunProfileKind.Debug,
      (request, token) => this.debugTests(request, token),
      false,
    );
    this.subscriptions.push(this.controller, runProfile, debugProfile);
    // Test files coming and going re-list: the panel tracks the folder
    // without an explicit refresh.
    const watcher = vscode.workspace.createFileSystemWatcher("**/*.rho");
    this.subscriptions.push(
      watcher,
      watcher.onDidCreate(() => void this.discover()),
      watcher.onDidDelete(() => void this.discover()),
    );
    // The manifest class re-lists too: which files `rho test --list` walks
    // is a manifest fact (the `[package].source` root the project's tests
    // sit under, the dependency graph the project reaches). A rho.toml
    // created, deleted or edited under a workspace folder re-runs the list.
    const manifestWatcher = vscode.workspace.createFileSystemWatcher("**/rho.toml");
    this.subscriptions.push(
      manifestWatcher,
      manifestWatcher.onDidCreate(() => void this.discover()),
      manifestWatcher.onDidChange(() => void this.discover()),
      manifestWatcher.onDidDelete(() => void this.discover()),
    );
  }

  /** Sync the items with `rho test --list` per workspace folder. A CLI that
   * cannot be probed leaves the panel empty and names the reason in the
   * output channel — never a thrown error into the editor's UI. */
  async discover(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const seen = new Set<string>();
    for (const folder of folders) {
      let files: string[];
      try {
        files = await this.listTestFiles(folder.uri.fsPath);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.outputLine(`rho test --list failed in ${folder.name}: ${message}`);
        continue;
      }
      for (const relPath of files) {
        const uri = vscode.Uri.file(join(folder.uri.fsPath, relPath));
        const id = uri.toString();
        seen.add(id);
        this.locations.set(id, { folderPath: folder.uri.fsPath, relPath });
        if (this.controller.items.get(id) === undefined) {
          const item = this.controller.createTestItem(id, relPath, uri);
          this.controller.items.add(item);
        }
      }
    }
    // Files that vanished leave the panel.
    for (const [id] of this.controller.items) {
      if (!seen.has(id)) {
        this.controller.items.delete(id);
        this.locations.delete(id);
      }
    }
  }

  /** Run (or re-run) what the request names — the whole panel when it names
   * nothing. Each file is its own `rho test <file>` process: the exit status
   * is the verdict, the output streams into the run. */
  private async runTests(request: vscode.TestRunRequest, token: vscode.CancellationToken): Promise<void> {
    const items = request.include ?? Array.from(this.controller.items, ([, item]) => item);
    const run = this.controller.createTestRun(request, "rho test", false);
    const cancel = token.onCancellationRequested(() => {
      for (const child of this.running) child.kill();
    });
    try {
      for (const item of items) {
        if (token.isCancellationRequested) {
          run.skipped(item);
          continue;
        }
        const location = this.locations.get(item.id);
        if (location === undefined) {
          run.skipped(item);
          continue;
        }
        run.enqueued(item);
        run.started(item);
        const startedAt = Date.now();
        const verdict = await this.spawnTestFile(location, run);
        if (verdict.ok) {
          run.passed(item, Date.now() - startedAt);
        } else {
          run.failed(item, [new vscode.TestMessage(failureSummary(verdict.stdout, verdict.stderr, verdict.exitCode))]);
        }
      }
    } finally {
      cancel.dispose();
      run.end();
    }
  }

  /** Debug what the request names — one test file at a time, under the `rho`
   * debugger the launch contribution wires to rho-dap. */
  private async debugTests(request: vscode.TestRunRequest, _token: vscode.CancellationToken): Promise<void> {
    const items = request.include ?? Array.from(this.controller.items, ([, item]) => item);
    if (items.length !== 1 || items[0] === undefined) {
      void vscode.window.showErrorMessage(
        "rho: debugging runs one test file at a time — use a file's Debug action in the Testing panel.",
      );
      return;
    }
    const location = this.locations.get(items[0].id);
    if (location === undefined) return;
    await vscode.debug.startDebugging(undefined, {
      type: "rho",
      request: "launch",
      name: `Debug ${location.relPath}`,
      program: join(location.folderPath, location.relPath),
      stopOnEntry: false,
    });
  }

  /** `rho test <relPath>` in the file's folder, stdout and stderr streamed
   * into the run verbatim and held back for the verdict digest. */
  private async spawnTestFile(
    location: TestFileLocation,
    run: vscode.TestRun,
  ): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number | null }> {
    return new Promise((resolve) => {
      const child = spawn(this.cliPath(), ["test", location.relPath], {
        cwd: location.folderPath,
        env: process.env,
      });
      this.running.add(child);
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stdout += text;
        run.appendOutput(text);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stderr += text;
        run.appendOutput(text);
      });
      child.on("error", (err: Error) => {
        this.running.delete(child);
        resolve({ ok: false, stdout, stderr: `${stderr}${stderr.length > 0 ? "\n" : ""}${err.message}`, exitCode: null });
      });
      child.on("exit", (code) => {
        this.running.delete(child);
        resolve({ ok: code === 0, stdout, stderr, exitCode: code });
      });
    });
  }

  /** `rho test --list` in the folder: the CLI names the files, exit 0. */
  private async listTestFiles(folderPath: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.cliPath(), ["test", "--list"], { cwd: folderPath, env: process.env });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code !== 0) {
          reject(new Error(`exit ${code}${stderr.trim().length > 0 ? `: ${stderr.trim()}` : ""}`));
          return;
        }
        resolve(parseTestFileList(stdout));
      });
    });
  }

  private cliPath(): string {
    return cliPathOf();
  }

  private outputLine(line: string): void {
    this.channel.appendLine(line);
  }

  dispose(): void {
    for (const child of this.running) child.kill();
    this.running.clear();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
    this.channel.dispose();
  }
}
