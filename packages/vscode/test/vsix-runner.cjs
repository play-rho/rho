/**
 * The clean-profile VSIX activation checks, run inside a real VS Code
 * extension host launched by `@vscode/test-electron` from
 * `test/vsix-install.test.mjs` (the `smoke:vsix` script). The host is
 * launched with NO development extension path that could satisfy it: the
 * rho extension under test is the copy INSTALLED from the packaged `.vsix`
 * into the launch's clean extensions directory. This file asserts:
 *
 * - the editor loaded exactly that installed copy (the extension's path is
 *   under the clean extensions directory, not this checkout),
 * - the extension ACTIVATES on a `.rho` document — the proof the shipped
 *   bundle is self-contained, since activation requires the bundled client
 *   runtime to resolve inside the archive's own payload,
 * - the activation registered the contributed commands (the bundle's
 *   `registerSaveHandlers`/command wiring ran),
 * - the grammar contribution routes the `.rho` document to the rho
 *   language (the VSIX's static contributions installed with it).
 */

const assert = require("node:assert/strict");
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

console.log("[vsix-runner] module loaded");

/**
 * The runner's own trace: console output AND, when RHO_VSIX_RUNNER_LOG
 * names a file, an append there. The editor's extension-test mode has been
 * observed to swallow the runner's failure report (the window then waits
 * forever instead of exiting with the error), so the file is the verdict
 * channel the launcher can always read — every step and every failure
 * lands in it before anything rethrows.
 */
function trace(line) {
  console.log(`[vsix-runner] ${line}`);
  const logFile = process.env.RHO_VSIX_RUNNER_LOG;
  if (logFile !== undefined && logFile !== "") {
    try {
      appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`, "utf8");
    } catch {
      // The file channel is best-effort; the console line already flew.
    }
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A deadline every wait answers to: a wait that never settles becomes a
 * named failure, never a wedged window. */
function bounded(promise, what, timeoutMs = 45000) {
  return Promise.race([
    promise,
    delay(timeoutMs).then(() => {
      throw new Error(`timed out waiting for ${what} (${timeoutMs}ms)`);
    }),
  ]);
}

async function until(what, probe, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  while (Date.now() < deadline) {
    latest = await bounded(probe(), `${what} (probe)`, 10000);
    if (latest) return latest;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function run() {
  const vscode = require("vscode");
  trace("run() entered");
  return (async () => {
    try {
      const extensionsDir = process.env.RHO_VSIX_EXTENSIONS_DIR;
      const program = process.env.RHO_VSIX_PROGRAM;
      assert.ok(extensionsDir, "RHO_VSIX_EXTENSIONS_DIR is not set");
      assert.ok(program, "RHO_VSIX_PROGRAM is not set");

      trace("looking up the installed extension");
      const extension = vscode.extensions.getExtension("play-rho.rho");
      assert.ok(extension, "the rho extension is not installed in the clean profile");
      trace(`the installed copy is at ${extension.extensionPath}`);

    // The loaded copy is the installed archive's, not the checkout's: the
    // clean extensions directory is the only place it could have come from.
    assert.ok(
      extension.extensionPath.replaceAll("\\", "/").startsWith(extensionsDir.replaceAll("\\", "/")),
      `the extension must load from the installed VSIX under ${extensionsDir} ` +
        `(loaded from ${extension.extensionPath})`,
    );

    // Activation: open a .rho document (the manifest's onLanguage:rho
    // event). A bundle missing its client runtime throws here.
    const uri = vscode.Uri.file(program);
    const document = await bounded(vscode.workspace.openTextDocument(uri), "the .rho document open");
    trace(`the .rho document opened with languageId=${document.languageId}`);
    assert.equal(document.languageId, "rho", "the VSIX grammar must route .rho to the rho language");
    await until("the rho extension's activation", async () => {
      try {
        await bounded(extension.activate(), "the extension's activation", 45000);
        return extension.isActive;
      } catch (err) {
        throw new Error(`the installed VSIX failed to activate: ${err?.message ?? err}`);
      }
    });
    trace("the extension activated");

    // The activation's command wiring ran: the contributed commands exist.
    const commands = await bounded(vscode.commands.getCommands(true), "the command listing");
    for (const expected of ["rho.restartServer", "rho.build", "rho.showToolchainMenu"]) {
      assert.ok(commands.includes(expected), `the contributed command ${expected} is missing after activation`);
    }
    trace("the contributed commands are registered");

    // The version the archive carries is the manifest's one-version law.
    const manifest = JSON.parse(readFileSync(join(extension.extensionPath, "package.json"), "utf8"));
    assert.equal(manifest.name, "rho");
    assert.ok(manifest.version, "the installed manifest carries a version");
    trace("the installed manifest checks out");
    } catch (err) {
      trace(`FAILED: ${err && err.stack ? err.stack : err}`);
      throw err;
    }
  })(); // Invoked: the harness awaits run()'s return, so this must be the
  // running check's promise — an uncalled async function resolves as a
  // vacuous pass and the window never signals, wedging the launch.
}

module.exports = { run };
