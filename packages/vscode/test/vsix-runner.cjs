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
const { readFileSync } = require("node:fs");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(what, probe, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  while (Date.now() < deadline) {
    latest = await probe();
    if (latest) return latest;
    await delay(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function run() {
  const vscode = require("vscode");
  return (async () => {
    const log = (what) => console.log(`[vsix-runner] ${what}`);
    const extensionsDir = process.env.RHO_VSIX_EXTENSIONS_DIR;
    const program = process.env.RHO_VSIX_PROGRAM;
    assert.ok(extensionsDir, "RHO_VSIX_EXTENSIONS_DIR is not set");
    assert.ok(program, "RHO_VSIX_PROGRAM is not set");

    const extension = vscode.extensions.getExtension("play-rho.rho");
    assert.ok(extension, "the rho extension is not installed in the clean profile");
    log(`the installed copy is at ${extension.extensionPath}`);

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
    const document = await vscode.workspace.openTextDocument(uri);
    log(`the .rho document opened with languageId=${document.languageId}`);
    assert.equal(document.languageId, "rho", "the VSIX grammar must route .rho to the rho language");
    await until("the rho extension's activation", async () => {
      try {
        await extension.activate();
        return extension.isActive;
      } catch (err) {
        throw new Error(`the installed VSIX failed to activate: ${err?.message ?? err}`);
      }
    });
    log("the extension activated");

    // The activation's command wiring ran: the contributed commands exist.
    const commands = await vscode.commands.getCommands(true);
    for (const expected of ["rho.restartServer", "rho.build", "rho.showToolchainMenu"]) {
      assert.ok(commands.includes(expected), `the contributed command ${expected} is missing after activation`);
    }
    log("the contributed commands are registered");

    // The version the archive carries is the manifest's one-version law.
    const manifest = JSON.parse(readFileSync(join(extension.extensionPath, "package.json"), "utf8"));
    assert.equal(manifest.name, "rho");
    assert.ok(manifest.version, "the installed manifest carries a version");
  });
}

module.exports = { run };
