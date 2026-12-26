/**
 * The clean-profile VSIX install/activation smoke: packages the extension
 * with the pinned `@vscode/vsce` (or takes `RHO_VSIX_PATH`), installs the
 * archive through the editor's own `--install-extension` into a fresh
 * extensions directory, and launches a real VS Code — the machine's own
 * when there is one (RHO_VSCODE_PATH or the standard macOS location),
 * otherwise a stable download into the OS temp dir, never into the
 * repository — with NO development extension path. The inner runner
 * (`vsix-runner.cjs`) then asserts what only a real installed copy proves:
 *
 * - the editor loaded the extension from the clean extensions directory
 *   (its path is under it — not this checkout, not a development host),
 * - the extension activates on a `.rho` document — which fails exactly when
 *   the shipped bundle cannot resolve its client runtime at activation,
 * - the activation registered the contributed commands and the grammar
 *   contribution routes a `.rho` document to the rho language.
 *
 * A development-host launch (the `smoke` script) loads the extension from
 * the checkout with the workspace's node_modules reachable; that shape can
 * mask a missing runtime dependency. This smoke is the shape a user's
 * machine takes: the archive alone.
 *
 * The run is opt-in so the regular `pnpm test` loop stays short:
 *
 *     pnpm --filter rho smoke:vsix
 *     RHO_VSIX_SMOKE=1 node --test test/vsix-install.test.mjs
 *
 * It skips itself — with a reason — when not requested, when
 * `@vscode/test-electron` is missing, or (download path) when the network
 * is unavailable. `RHO_VSIX_SMOKE_STRICT=1` (the release workflow sets it)
 * turns the environment skips into failures: a release must not ship on a
 * skipped activation proof. `RHO_VSIX_SKIP_DOWNLOAD=1` reuses the previously
 * downloaded VS Code and skips (rather than going online) when there is
 * none. The Linux release job runs the smoke under `xvfb-run` (a real
 * display surface); locally on macOS the machine's own editor is used.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("../", import.meta.url));

/** Where the downloaded VS Code and the clean profile live (shared with the
 * development-host smoke, so one download serves both). */
const CACHE_DIR = join(tmpdir(), "rho-vscode-smoke");
const EXECUTABLE_RECORD = join(CACHE_DIR, "executable-path.txt");

const smokeRequested = ["1", "true"].includes(process.env.RHO_VSIX_SMOKE ?? "");
const strict = process.env.RHO_VSIX_SMOKE_STRICT === "1";
const skipDownload = process.env.RHO_VSIX_SKIP_DOWNLOAD === "1";

/** A release leg must not pass on a skipped proof; a local run skips named. */
function failOrSkip(t, reason) {
  if (strict) {
    t.fail(`strict mode: the smoke must not be skipped on a release leg (${reason})`);
    return;
  }
  t.skip(reason);
}

/** The machine's own VS Code, when there is one: exercising the extension in
 * the editor the user actually runs needs no download. An explicit
 * RHO_VSCODE_PATH wins, then the standard macOS location. */
function installedVsCode() {
  const candidate = process.env.RHO_VSCODE_PATH ?? "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
  return existsSync(candidate) ? candidate : "";
}

/** A cached VS Code executable from an earlier successful run, if any. */
function cachedExecutable() {
  return existsSync(EXECUTABLE_RECORD) ? readFileSync(EXECUTABLE_RECORD, "utf8").trim() : "";
}

async function networkReachable() {
  try {
    const response = await fetch("https://update.code.visualstudio.com/api/releases/stable", {
      method: "HEAD",
      signal: AbortSignal.timeout(10000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * The real host for the smoke leg: `@vscode/test-electron` and a VS Code
 * executable, resolved exactly once per leg (the machine's own editor when
 * there is one, else the cached or freshly downloaded one), or a skip with
 * the reason.
 */
async function realHost(t) {
  let testElectron;
  try {
    testElectron = await import("@vscode/test-electron");
  } catch {
    failOrSkip(
      t,
      "@vscode/test-electron is not installed. Run `pnpm install` in packages/vscode to get the real-host harness.",
    );
    return { testElectron: undefined, executablePath: "" };
  }

  if (!smokeRequested) {
    failOrSkip(
      t,
      "the VSIX install/activation smoke is opt-in (it packages, installs and launches VS Code). Run `pnpm --filter rho smoke:vsix`.",
    );
    return { testElectron, executablePath: "" };
  }

  let executablePath = "";
  if (skipDownload) {
    executablePath = cachedExecutable() || installedVsCode();
    if (executablePath === "" || !existsSync(executablePath)) {
      failOrSkip(
        t,
        "RHO_VSIX_SKIP_DOWNLOAD=1 but no cached VS Code exists. Run the smoke once without the variable to download it.",
      );
      return { testElectron, executablePath: "" };
    }
  } else if (installedVsCode() !== "") {
    // The machine's own editor: no download, no network, and the closest
    // thing to the environment the user sees.
    mkdirSync(CACHE_DIR, { recursive: true });
    executablePath = installedVsCode();
  } else {
    if (!(await networkReachable())) {
      failOrSkip(
        t,
        "offline — update.code.visualstudio.com is unreachable, cannot download VS Code.",
      );
      return { testElectron, executablePath: "" };
    }
    try {
      mkdirSync(CACHE_DIR, { recursive: true });
      executablePath = await testElectron.downloadAndUnzipVSCode({
        version: "stable",
        cachePath: CACHE_DIR,
        reporter: new testElectron.SilentReporter(),
      });
      writeFileSync(EXECUTABLE_RECORD, executablePath, "utf8");
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      failOrSkip(
        t,
        `downloading VS Code failed, so the installed VSIX could not be activated (${reason}).`,
      );
      return { testElectron, executablePath: "" };
    }
  }
  return { testElectron, executablePath };
}

/** The VSIX under test: `RHO_VSIX_PATH` names a prebuilt archive (the
 * release workflow passes the artifact it packaged); otherwise the pinned
 * vsce packages the current tree into the temp dir. */
function packageVsix(work) {
  const provided = process.env.RHO_VSIX_PATH ?? "";
  if (provided !== "") {
    assert.ok(existsSync(provided), `RHO_VSIX_PATH names ${provided}, which does not exist`);
    return provided;
  }
  const vsceBin = join(HERE, "node_modules", ".bin", "vsce");
  assert.ok(existsSync(vsceBin), "the pinned @vscode/vsce is not installed: run `pnpm install`");
  const vsix = join(work, "rho.vsix");
  const packed = spawnSync(vsceBin, ["package", "--no-dependencies", "--out", vsix], {
    cwd: HERE,
    encoding: "utf8",
  });
  assert.equal(packed.status, 0, `vsce package failed:\n${packed.stdout}\n${packed.stderr}`);
  return vsix;
}

describe("the VSIX installs and activates in a clean profile", () => {
  it("installs the archive into a fresh extensions dir and activates it in a real VS Code", { timeout: 600_000 }, async (t) => {
    const { testElectron, executablePath } = await realHost(t);
    if (executablePath === "") return;

    const work = mkdtempSync(join(tmpdir(), "rho-vsix-install-"));
    try {
      const vsix = packageVsix(work);

      // The clean profile: an empty extensions directory (the archive is
      // its only resident) and an empty user-data dir — the shape a user's
      // machine takes on first install.
      const extensionsDir = join(work, "extensions");
      const userDataDir = join(work, "user-data");
      mkdirSync(extensionsDir, { recursive: true });
      mkdirSync(userDataDir, { recursive: true });

      // Install through the editor's own CLI — the same command a user's
      // `Extensions: Install from VSIX...` runs. The CLI entry is the app's
      // `bin/code` wrapper (the raw macOS/Windows executable launches the
      // GUI app instead of processing the install); on the Linux archives
      // the wrapper sits beside the executable at bin/code, and the
      // executable itself is the fallback.
      const cliCandidates = [
        join(executablePath, "..", "..", "Resources", "app", "bin", "code"), // macOS layout
        join(executablePath, "..", "bin", "code"), // Linux archive layout
        executablePath,
      ];
      const cliPath = cliCandidates.find((candidate) => existsSync(candidate));
      assert.ok(cliPath, `no VS Code CLI found next to ${executablePath}`);
      const installed = spawnSync(
        cliPath,
        [
          "--extensions-dir", extensionsDir,
          "--user-data-dir", userDataDir,
          "--install-extension", vsix,
        ],
        { encoding: "utf8", timeout: 120_000 },
      );
      assert.equal(
        installed.status,
        0,
        `--install-extension failed:\n${installed.stdout}\n${installed.stderr}`,
      );
      assert.match(
        `${installed.stdout}${installed.stderr}`,
        /successfully installed/i,
        "the editor must report the install as successful",
      );

      // The install landed on disk: exactly one rho extension resident in
      // the clean directory, carrying the real manifest.
      const installedDirs = readdirSync(extensionsDir).filter((name) => /^play-rho\.rho-/.test(name));
      assert.equal(installedDirs.length, 1, `the clean extensions dir must hold exactly one rho install: ${installedDirs.join(", ")}`);
      const installedManifest = JSON.parse(
        readFileSync(join(extensionsDir, installedDirs[0], "package.json"), "utf8"),
      );
      assert.equal(installedManifest.publisher, "play-rho");
      assert.equal(installedManifest.name, "rho");

      // A scratch workspace with one .rho file: the activation event the
      // manifest promises (`onLanguage:rho`).
      const workspace = join(work, "workspace");
      mkdirSync(workspace, { recursive: true });
      const program = join(workspace, "hello.rho");
      writeFileSync(program, "fn main() -> i32 {\n  0\n}\n", "utf8");

      // `runTests` requires a development extension path; the installed
      // extension must NOT be the development copy, so the path points at a
      // minimal placeholder manifest in the temp dir — an extension with no
      // code and no contributions, whose only job is to satisfy the flag.
      const placeholder = join(work, "vsix-host");
      mkdirSync(placeholder, { recursive: true });
      writeFileSync(
        join(placeholder, "package.json"),
        JSON.stringify({
          name: "vsix-host",
          publisher: "play-rho",
          version: "0.0.0",
          engines: { vscode: "^1.85.0" },
        }, null, 2),
        "utf8",
      );

      // The runner rides the temp dir too: a runner file inside a checkout
      // wedges the extension-test window on a machine whose editor has that
      // checkout open (the window never finishes its test bootstrap), while
      // the same file outside any repository runs clean. The copy is the
      // same checks; the path is the only difference. The runner's trace
      // file rides beside it: the editor's extension-test mode has been
      // observed to swallow the runner's failure report, so the file — not
      // the console — is the verdict channel this launcher reads.
      const runner = join(work, "vsix-runner.cjs");
      writeFileSync(runner, readFileSync(join(HERE, "test", "vsix-runner.cjs"), "utf8"), "utf8");
      const runnerTrace = join(work, "vsix-runner.log");

      /** The launch's own deadline, inside the test's timeout: every wait
       * the runner performs is bounded, so a window that outlives this has
       * wedged below the runner's reach (the harness never signalled). The
       * deadline turns that into a named failure with the trace — never a
       * silent hang until the job timeout. */
      const launchDeadlineMs = 300_000;
      const traceTail = () => {
        try {
          return readFileSync(runnerTrace, "utf8").split("\n").filter((l) => l.length > 0).slice(-12).join("\n");
        } catch {
          return "(the runner never wrote its trace)";
        }
      };

      let deadlineTimer;
      const launchDeadline = new Promise((_, reject) => {
        deadlineTimer = setTimeout(() => {
          // A wedged window never signals, and runTests' child handle would
          // keep this process alive forever after. The launch's processes
          // are the only ones carrying this run's user-data dir (an mkdtemp
          // path no other process holds), so reap them best-effort — then
          // name the failure. Windows has no pkill; the smoke runs on macOS
          // and Linux (the release job is ubuntu).
          if (process.platform !== "win32") {
            spawnSync("pkill", ["-f", userDataDir]);
          }
          reject(new Error(`the extension-test window never finished inside ${launchDeadlineMs}ms (wedged launch)`));
        }, launchDeadlineMs);
        // The timer alone never holds the event loop: on the success path it
        // is cleared below, and on the wedge path the editor's own handles
        // keep the run alive until the reap.
        deadlineTimer.unref?.();
      });

      try {
        await Promise.race([
          testElectron.runTests({
            vscodeExecutablePath: executablePath,
            extensionDevelopmentPath: placeholder,
            extensionTestsPath: runner,
            launchArgs: [
              workspace,
              // No blanket --disable-extensions: the installed VSIX must load.
              // The profile is clean, so nothing else CAN interfere — but the
              // app's own heavyweight builtins still start, and their startup
              // work (repository scanning, the agent host's catalog churn)
              // has been observed to starve the extension-test bootstrap's
              // synchronous frame on a loaded machine. Mute those two by id;
              // everything installed stays enabled.
              "--extensions-dir", extensionsDir,
              "--user-data-dir", userDataDir,
              "--disable-workspace-trust",
              "--disable-extension", "ms-vscode.remote-repositories",
              "--disable-extension", "github.vscode-pull-request-github",
            ],
            extensionTestsEnv: {
              RHO_VSIX_EXTENSIONS_DIR: extensionsDir,
              RHO_VSIX_PROGRAM: program,
              RHO_VSIX_RUNNER_LOG: runnerTrace,
            },
          }),
          launchDeadline,
        ]);
      } catch (err) {
        // surface the runner's own trace beside the harness's bare exit
        // code — the steps it took and the failure it hit, on the record.
        // The deadline's rejection lands here too, so a wedge reports the
        // same way: the steps taken, then the failure.
        throw new Error(`${err?.message ?? err}\n--- the runner's trace ---\n${traceTail()}`);
      } finally {
        clearTimeout(deadlineTimer);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
