/**
 * Real-host smoke test: launches a real VS Code (downloaded to the OS temp
 * dir, never into the repository) with the extension loaded from this
 * checkout, opens a broken `.rho` file, and asserts a diagnostic and
 * completion answers arrive. The inner checks live in `smoke-runner.cjs`.
 *
 * The run is opt-in so the regular `pnpm test` loop stays short:
 *
 *     pnpm --filter @play-rho/vscode smoke
 *     RHO_VSCODE_SMOKE=1 node --test test/*.test.mjs
 *
 * It skips itself — with a reason — when not requested, when
 * `@vscode/test-electron` is missing, or when the network is unavailable.
 * `RHO_VSCODE_SKIP_DOWNLOAD=1` reuses the previously downloaded VS Code and
 * skips (rather than going online) when there is none.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("../", import.meta.url));

const SMOKE_SOURCE = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';

/** Where the downloaded VS Code and the scratch workspace live. */
const CACHE_DIR = join(tmpdir(), "rho-vscode-smoke");
const EXECUTABLE_RECORD = join(CACHE_DIR, "executable-path.txt");

const smokeRequested = ["1", "true"].includes(process.env.RHO_VSCODE_SMOKE ?? "");
const skipDownload = process.env.RHO_VSCODE_SKIP_DOWNLOAD === "1";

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

describe("real-host smoke (downloads and launches VS Code)", () => {
  it("publishes server diagnostics and completion in a real VS Code", { timeout: 600_000 }, async (t) => {
    let testElectron;
    try {
      testElectron = await import("@vscode/test-electron");
    } catch {
      t.skip(
        "skipped: @vscode/test-electron is not installed. " +
          "Run `pnpm install` in packages/vscode to get the real-host harness.",
      );
      return;
    }

    if (!smokeRequested) {
      t.skip(
        "skipped: the real-host smoke is opt-in (it downloads and launches VS Code). " +
          "Run `pnpm --filter rho smoke`.",
      );
      return;
    }

    let executablePath = "";
    if (skipDownload) {
      executablePath = cachedExecutable();
      if (executablePath === "" || !existsSync(executablePath)) {
        t.skip(
          "skipped: RHO_VSCODE_SKIP_DOWNLOAD=1 but no cached VS Code exists. " +
            "Run the smoke once without the variable to download it.",
        );
        return;
      }
    } else {
      if (!(await networkReachable())) {
        t.skip("skipped: offline — update.code.visualstudio.com is unreachable, cannot download VS Code.");
        return;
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
        t.skip(
          `skipped: downloading VS Code failed, so the real host could not be checked ` +
            `(${reason}). The harness stays in place; CI with network access runs it.`,
        );
        return;
      }
    }

    // A scratch workspace outside the repository holding the broken program.
    const workspace = mkdtempSync(join(tmpdir(), "rho-vscode-smoke-run-"));
    const brokenFile = join(workspace, "broken.rho");
    writeFileSync(brokenFile, SMOKE_SOURCE, "utf8");

    try {
      await testElectron.runTests({
        vscodeExecutablePath: executablePath,
        extensionDevelopmentPath: HERE,
        extensionTestsPath: join(HERE, "test", "smoke-runner.cjs"),
        launchArgs: [
          workspace,
          "--disable-extensions",
          // Keep the editor profile out of the repository: the library's own
          // defaults would drop `.vscode-test` into the working directory.
          `--extensions-dir=${join(CACHE_DIR, "extensions")}`,
          `--user-data-dir=${join(CACHE_DIR, "user-data")}`,
        ],
        extensionTestsEnv: { RHO_SMOKE_FILE: brokenFile },
      });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
