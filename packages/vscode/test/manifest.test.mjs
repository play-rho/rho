/**
 * The manifest's promises, cross-checked against what the code ships: every
 * activation event names a contributed trigger, the task definition's schema
 * is the shape the provider accepts, the problem matcher labels are the
 * constants the tasks attach, the debugger's adapter-executable command is
 * one the extension contributes and its launch schema parses, the declared
 * configuration defaults are exactly the code's fallback defaults (and every
 * server-facing setting the manifest documents is one the handshake
 * forwards), and the untouched-settings launches resolve into this checkout's
 * built server and debug adapter.
 *
 * Run `pnpm build` first: the extension modules and the language server are
 * loaded from their build output.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

// The tasks and server-command modules are built CommonJS and free of the
// `vscode` module, so they require directly.
const tasks = require("../dist/tasks.js");
const {
  resolveServerCommand,
  resolveDapCommand,
} = require("../dist/serverCommand.js");

/**
 * A stand-in just deep enough to load the built extension module (whose
 * import surface is the languageclient library's protocol adapters plus the
 * configuration reads `rhoSection` makes when called): every knob answers
 * its fallback, so `rhoSection()` here speaks the code's own defaults.
 */
function loadExtensionWithFallbackConfig() {
  const MinimalVsCode = {
    version: "1.85.0",
    CompletionItem: class CompletionItem {},
    CodeLens: class CodeLens {},
    DocumentLink: class DocumentLink {},
    CodeAction: class CodeAction {},
    Diagnostic: class Diagnostic {},
    CallHierarchyItem: class CallHierarchyItem {},
    TypeHierarchyItem: class TypeHierarchyItem {},
    SymbolInformation: class SymbolInformation {},
    InlayHint: class InlayHint {},
    CancellationError: class CancellationError extends Error {},
    Disposable: class Disposable {},
    EventEmitter: class EventEmitter {},
    CancellationTokenSource: class CancellationTokenSource {},
    workspace: {
      getConfiguration: () => ({ get: (_key, fallback) => fallback }),
    },
  };
  const originalLoad = Module._load;
  Module._load = function patched(request, ...rest) {
    return request === "vscode"
      ? MinimalVsCode
      : originalLoad.call(this, request, ...rest);
  };
  try {
    return require("../dist/extension.js");
  } finally {
    Module._load = originalLoad;
  }
}

// The built extension, loaded once with the stand-in: its exports give the
// code's own fallback defaults and the client's wire method.
const extension = loadExtensionWithFallbackConfig();

const contributedCommands = manifest.contributes.commands.map(
  (entry) => entry.command,
);
const settings = manifest.contributes.configuration.properties;
const settingDefault = (name) => settings[name]?.default;

describe("manifest activation and task contributions", () => {
  it("wakes for a .rho file and for a rho task, and both triggers are contributed", () => {
    const languageIds = manifest.contributes.languages.map(
      (language) => language.id,
    );
    const taskTypes = manifest.contributes.taskDefinitions.map(
      (definition) => definition.type,
    );
    for (const event of manifest.activationEvents) {
      const onLanguage = /^onLanguage:(.+)$/.exec(event);
      const onTaskType = /^onTaskType:(.+)$/.exec(event);
      if (onLanguage !== null) {
        assert.ok(
          languageIds.includes(onLanguage[1]),
          `'${event}' names a contributed language`,
        );
      } else if (onTaskType !== null) {
        assert.ok(
          taskTypes.includes(onTaskType[1]),
          `'${event}' names a contributed task type`,
        );
      } else {
        assert.fail(`unrecognized activation event '${event}'`);
      }
    }
    assert.ok(
      manifest.activationEvents.includes("onLanguage:rho"),
      "opening a .rho file must wake the extension",
    );
    assert.ok(
      manifest.activationEvents.includes("onTaskType:rho"),
      "a rho task (tasks.json, the task list) must wake the extension",
    );
  });

  it("declares the task definition the provider accepts: type, required command, the five subcommands", () => {
    const definitions = manifest.contributes.taskDefinitions;
    assert.equal(definitions.length, 1, "the rho task type is declared once");
    const definition = definitions[0];
    assert.equal(
      definition.type,
      tasks.TASK_TYPE,
      "the declared type is the constant the provider checks",
    );
    assert.deepEqual(
      definition.required,
      ["command"],
      "command is the required property",
    );
    const enumValues = definition.properties.command.enum;
    assert.ok(
      Array.isArray(enumValues) && enumValues.length === 5,
      "the five CLI subcommands are declared",
    );
    for (const command of enumValues) {
      assert.ok(
        tasks.isRhoCommand(command),
        `'${command}' is a command the provider accepts`,
      );
    }
    for (const command of ["build", "check", "test", "fmt", "run"]) {
      assert.ok(
        enumValues.includes(command),
        `'${command}' is offered to tasks.json authors`,
      );
    }
    assert.equal(
      tasks.isRhoCommand("clean"),
      false,
      "a non-task subcommand is not accepted",
    );
    assert.equal(
      definition.properties.file.type,
      "string",
      "the file argument is a string",
    );
    assert.equal(definition.properties.args.type, "array", "args is a list");
    assert.deepEqual(
      definition.properties.args.items,
      { type: "string" },
      "args carries strings",
    );
  });

  it("contributes the problem matchers under the labels the tasks attach", () => {
    assert.equal(tasks.PROBLEM_MATCHER, "$rho");
    assert.equal(tasks.PROBLEM_MATCHER_TEST, "$rho-test");
    const names = manifest.contributes.problemMatchers.map(
      (matcher) => `$${matcher.name}`,
    );
    assert.ok(
      names.includes(tasks.PROBLEM_MATCHER),
      "the build matcher is contributed",
    );
    assert.ok(
      names.includes(tasks.PROBLEM_MATCHER_TEST),
      "the test-failure matcher is contributed",
    );
  });
});

describe("manifest debugger contribution", () => {
  it("wires the rho debugger to a contributed adapter command and a launch schema", () => {
    const debuggers = manifest.contributes.debuggers;
    assert.equal(debuggers.length, 1, "one debugger is declared");
    const debuggerEntry = debuggers[0];
    assert.equal(debuggerEntry.type, "rho");
    assert.ok(
      debuggerEntry.languages.includes("rho"),
      "the debugger claims the rho language",
    );
    assert.ok(
      contributedCommands.includes(debuggerEntry.adapterExecutableCommand),
      `'${debuggerEntry.adapterExecutableCommand}' must be a contributed command, or launch refuses with 'command not found'`,
    );
    const launch = debuggerEntry.configurationAttributes.launch;
    assert.deepEqual(
      launch.required,
      ["program"],
      "a launch names the program to debug",
    );
    assert.equal(launch.properties.program.type, "string");
    assert.equal(launch.properties.stopOnEntry.type, "boolean");
    assert.equal(
      launch.properties.stopOnEntry.default,
      false,
      "a launch without stopOnEntry runs free",
    );
  });

  it("offers a launch snippet whose body parses into a rho launch configuration", () => {
    const snippets = manifest.contributes.debuggers[0].configurationSnippets;
    assert.ok(
      snippets.length >= 1,
      "the debug config picker offers a rho entry",
    );
    for (const snippet of snippets) {
      const body = snippet.body;
      assert.equal(
        body.type,
        "rho",
        `${snippet.label}: the snippet's type is the debugger's`,
      );
      assert.equal(
        body.request,
        "launch",
        `${snippet.label}: the snippet launches`,
      );
      assert.equal(
        typeof body.program,
        "string",
        `${snippet.label}: the snippet names a program`,
      );
      assert.match(
        body.program,
        /\$\{workspaceFolder\}/,
        `${snippet.label}: the program is workspace-relative`,
      );
    }
  });
});

describe("configuration defaults and the code's fallbacks", () => {
  it("declares the debounce default the client's coalescer is built with", () => {
    assert.equal(
      extension.CHANGE_DEBOUNCE_MS_DEFAULT,
      settingDefault("rho.lsp.changeDebounceMs"),
      "the manifest's default and the client's built-in window must agree",
    );
  });

  it("declares every server-facing default exactly as the handshake forwards it", () => {
    const fallbacks = extension.rhoSection();
    const forwarded = {
      "rho.inlay.typeHints": fallbacks.inlay.typeHints,
      "rho.inlay.parameterHints": fallbacks.inlay.parameterHints,
      "rho.lint.disabled": fallbacks.lint.disabled,
      "rho.format.enabled": fallbacks.format.enabled,
      "rho.analysis.analysisTimeoutMs": fallbacks.analysis.analysisTimeoutMs,
      "rho.analysis.requestTimeoutMs": fallbacks.analysis.requestTimeoutMs,
      "rho.analysis.maxDocumentBytes": fallbacks.analysis.maxDocumentBytes,
    };
    for (const [name, codeDefault] of Object.entries(forwarded)) {
      assert.ok(name in settings, `'${name}' is documented to the user`);
      assert.deepEqual(
        codeDefault,
        settings[name].default,
        `'${name}': the manifest's default and the code's fallback must agree — an untouched editor must get what the documentation promises`,
      );
    }
  });

  it("forwards nothing the manifest does not document", () => {
    const fallbacks = extension.rhoSection();
    const leaves = [];
    const walk = (section, path) => {
      for (const [key, value] of Object.entries(section)) {
        const name = `${path}.${key}`;
        if (value !== null && typeof value === "object") walk(value, name);
        else leaves.push(name);
      }
    };
    walk(fallbacks, "rho");
    for (const name of leaves) {
      assert.ok(
        name in settings,
        `'${name}' is forwarded to the server but documented under '${name}'`,
      );
    }
  });

  it("defaults formatting and the debug adapter path to what the code resolves", () => {
    assert.equal(
      manifest.contributes.configurationDefaults?.["[rho]"]?.[
        "editor.defaultFormatter"
      ],
      `${manifest.publisher}.${manifest.name}`,
      "a rho document's default formatter is this extension",
    );
    // The adapter's documented default must be the spelling the resolution
    // treats as sibling-eligible, so an untouched checkout debugs against its
    // own build rather than hunting PATH for a command that may not exist.
    const dapDefault = settingDefault("rho.dap.path");
    const resolved = resolveDapCommand(ROOT, dapDefault, []);
    assert.equal(
      resolved.runWithNode,
      true,
      `the default '${dapDefault}' resolves to the checkout's build`,
    );
    assert.ok(
      existsSync(resolved.args[0]),
      "the resolved debug adapter exists: run `pnpm build` first",
    );
    const lspDefault = settingDefault("rho.lsp.path");
    const server = resolveServerCommand(ROOT, lspDefault, []);
    assert.equal(
      server.runWithNode,
      true,
      `the default '${lspDefault}' resolves to the checkout's build`,
    );
    assert.ok(
      existsSync(server.args[0]),
      "the resolved language server exists: run `pnpm build` first",
    );
  });
});

describe("manifest packaging and wire contracts", () => {
  it("ships every file its contributions reference, and the entry is the bundle", () => {
    for (const required of [
      "dist/extension.js",
      "snippets",
      "syntaxes",
      "language-configuration.json",
    ]) {
      assert.ok(manifest.files.includes(required), `'${required}' is packaged`);
    }
    // The payload is the esbuild bundle, not the tsc tree: the whole
    // runtime — the extension's modules and its client library — rides
    // inside dist/extension.js (scripts/bundle-extension.mjs), because the
    // VSIX ships no node_modules and no runtime dependencies. Shipping the
    // per-module tsc output beside it would be dead weight the editor
    // never loads.
    assert.equal(manifest.files.includes("dist"), false, "the tsc dist tree is not shipped");
    assert.match(
      manifest.main,
      /^\.\/dist\/extension\.js$/,
      "the entry point is the bundle",
    );
    assert.ok(
      existsSync(join(ROOT, manifest.main)),
      "the extension is not built: run `pnpm build` first",
    );
  });

  it("listens for the degraded announcement under the server's own wire method", async () => {
    const lsp = await import(
      fileURLToPath(new URL("../../lsp/dist/src/handlers.js", import.meta.url))
    );
    assert.equal(
      extension.DEGRADED_NOTIFICATION,
      lsp.DEGRADED_NOTIFICATION_METHOD,
      "the client's notification filter and the server's announcement must spell the same method",
    );
  });
});
