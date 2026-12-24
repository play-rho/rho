/**
 * The prettier plugin's repository-level contracts — the legs
 * that live at the repo, not inside the plugin package:
 *
 * 1. The repository's own `.prettierrc` runs the plugin on `examples/`:
 *    resolving the repo config for an examples file names the plugin, the
 *    resolved config formats an examples file to its own bytes, and the
 *    exact command CI would run — `prettier --check examples` — passes
 *    against the real prettier bin.
 * 2. The VS Code extension's formatter and the plugin agree: the language
 *    server's `textDocument/formatting` — the formatter the extension
 *    drives (Shift+Alt+F, and format-on-save) — answers the plugin's bytes:
 *    a canonical document needs no edit and the plugin changes nothing; a
 *    messy document is one whole-document edit carrying exactly the
 *    plugin's answer, a CRLF document included (both sides land on the LF
 *    canonical text); over a sample of the examples and the std the two
 *    never disagree.
 *
 * The fixpoint and parity contracts over the whole corpus are the plugin
 * package's own suite (packages/prettier-plugin-rho/test); this file keeps
 * to what only the repo can prove — the config wiring and the editor
 * agreement.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import prettier from "prettier";
import rhoPlugin from "../packages/prettier-plugin-rho/dist/index.js";
import { LspServer } from "../packages/lsp/dist/src/handlers.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PRETTIER_BIN = join(ROOT, "node_modules", "prettier", "bin", "prettier.cjs");
const PLUGIN_NAME = "@play-rho/prettier-plugin-rho";

/** Every `.rho` file under a repo tree, sorted. */
function rhoFiles(tree) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry.endsWith(".rho")) out.push(path);
    }
  };
  walk(join(ROOT, tree));
  return out.sort();
}

describe("the repository's .prettierrc runs the plugin on examples/", () => {
  it("resolves the repo config for an examples file to the plugin", async () => {
    const file = join(ROOT, "examples", "01-fibonacci.rho");
    const config = await prettier.resolveConfig(file, { cwd: ROOT });
    assert.ok(config !== null, "the repo must carry a prettier config");
    assert.deepEqual(config.plugins, [PLUGIN_NAME]);
  });

  it("the resolved config formats an examples file to its own bytes", async () => {
    const file = rhoFiles("examples")[0];
    const config = (await prettier.resolveConfig(file, { cwd: ROOT })) ?? {};
    const source = readFileSync(file, "utf8");
    // The plugin object rides in directly so this leg measures the config's
    // routing, not module resolution; the CLI leg below proves the name
    // resolves from the repo too.
    const formatted = await prettier.format(source, {
      ...config,
      plugins: [rhoPlugin],
      filepath: file,
    });
    assert.equal(formatted, source);
  });

  it("`prettier --check examples` passes — the command CI runs", () => {
    const run = spawnSync(process.execPath, [PRETTIER_BIN, "--check", "examples"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(
      run.status, 0,
      `prettier --check examples failed:\n${run.stdout || run.stderr}`,
    );
    assert.match(run.stdout, /All matched files use Prettier code style/);
  });
});

/** A minimal in-process LSP session: the formatter the extension drives. */
function makeLsp() {
  const server = new LspServer({ sendNotification: () => {}, onExit: () => {} });
  let nextId = 1;
  return {
    notify(method, params) {
      server.handleMessage({ jsonrpc: "2.0", method, params });
    },
    request(method, params) {
      return server.handleMessage({ jsonrpc: "2.0", id: nextId++, method, params });
    },
  };
}

describe("the VS Code extension's formatter and the plugin agree", () => {
  const lsp = makeLsp();
  let opened = 0;

  /** Open `text` as a document, format it, close it; return the edits. */
  function formatThroughExtension(name, text) {
    const uri = pathToFileURL(join(ROOT, "scratch", `doc${opened++}-${name}.rho`)).href;
    lsp.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "rho", version: 1, text },
    });
    const resp = lsp.request("textDocument/formatting", {
      textDocument: { uri },
      options: { tabSize: 2, insertSpaces: true },
    });
    lsp.notify("textDocument/didClose", { textDocument: { uri } });
    assert.equal(resp.error, undefined);
    return resp.result;
  }

  it("a canonical document needs no edit from either side", async () => {
    const file = join(ROOT, "examples", "01-fibonacci.rho");
    const source = readFileSync(file, "utf8");
    const edits = formatThroughExtension("canonical", source);
    assert.deepEqual(edits, [], "the extension's formatter must not touch a formatted file");
    const throughPlugin = await prettier.format(source, { parser: "rho", plugins: [rhoPlugin] });
    assert.equal(throughPlugin, source, "the plugin leaves the same bytes in place");
  });

  it("a messy document is one whole-document edit carrying the plugin's bytes", async () => {
    const messy = "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n";
    const edits = formatThroughExtension("messy", messy);
    assert.equal(edits.length, 1);
    const throughPlugin = await prettier.format(messy, { parser: "rho", plugins: [rhoPlugin] });
    assert.equal(edits[0].newText, throughPlugin);
  });

  it("a CRLF document is one edit carrying the same bytes the plugin answers", async () => {
    // The extension hands the raw text to the formatter; prettier
    // normalizes the input's CRLF before its parser runs. Both answer the
    // canonical LF text, and this leg is the pin that they do it identically.
    const crlf = "fn main() -> i32 {\r\n  let total=1;\r\n    total+0\r\n}\r\n";
    const edits = formatThroughExtension("crlf", crlf);
    assert.equal(edits.length, 1);
    const throughPlugin = await prettier.format(crlf, { parser: "rho", plugins: [rhoPlugin] });
    assert.equal(edits[0].newText, throughPlugin);
    assert.ok(!edits[0].newText.includes("\r"), "the answer is the LF canonical text");
  });

  it("a comment the formatter cannot move is refused by both sides", async () => {
    const unplaceable = "fn main() -> i32 {\n  let x /* mid */ = 1;\n  x\n}\n";
    assert.equal(formatThroughExtension("unplaceable", unplaceable), null);
    const throughPlugin = await prettier.format(unplaceable, { parser: "rho", plugins: [rhoPlugin] });
    assert.equal(throughPlugin, unplaceable, "the plugin answers the untouched source");
  });

  it("over a sample of the examples and the std the two never disagree", async () => {
    // Every fifth example and every twentieth std unit keeps the leg under
    // a second (each didOpen type-checks its document) while covering both
    // trees; the whole-corpus parity against the same formatter core is the
    // plugin package's own suite.
    const sample = [
      ...rhoFiles("examples").filter((_, i) => i % 5 === 0),
      ...rhoFiles(join("packages", "std", "src")).filter((_, i) => i % 20 === 0),
    ];
    assert.ok(sample.length >= 20, `the sample is too thin: ${sample.length}`);
    const disagreements = [];
    for (const file of sample) {
      const source = readFileSync(file, "utf8");
      const edits = formatThroughExtension(file, source);
      const throughPlugin = await prettier.format(source, { parser: "rho", plugins: [rhoPlugin] });
      const throughExtension = edits === null ? null : edits.length === 0 ? source : edits[0].newText;
      if (throughExtension !== throughPlugin) disagreements.push(file);
    }
    assert.deepEqual(disagreements, []);
  });
});
