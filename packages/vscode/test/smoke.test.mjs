/**
 * Real-host smoke test: launches a real VS Code — the machine's own when
 * there is one (RHO_VSCODE_PATH or the standard macOS location), otherwise a
 * stable download into the OS temp dir, never into the repository — with the
 * extension loaded from this checkout. The inner checks live in
 * `smoke-runner.cjs`: diagnostics and every editor-facing provider through
 * the real commands, format-on-save rewriting the file on disk, the `rho`
 * build task mapping the real CLI's stderr onto Problems through the
 * `$rho` matcher, the imported std units' real completion surfaces
 * (`sort.` with byCmp's generic signature, `iter.`) and the
 * `sort.byCmp` hover carrying the sign-law doc, the method-sugar dot
 * completion with the receiver pre-filled and its doc-comment hover, an
 * imported-but-closed file's diagnostics publishing under their own URI and
 * clearing through the real file watcher, and the status bar naming
 * the toolchain version. The newer language shapes have their own legs: the
 * E0206 qualified-call rewrite applied from the lightbulb, the slice-view
 * shapes (hover naming `Slice[i32]`, the slice surface after a dot), the
 * E0216 slice-return refusal under its own code, and the bare `rho test`
 * task running a passing exit-status suite in the manifest-less workspace.
 * A second leg opens a `rho.toml` project workspace — the other half of the
 * activation promise — and proves activation, a server request over a
 * project file, the project build/test task discovery and the status bar
 * through the real host (`project-runner.cjs`).
 *
 * The run is opt-in so the regular `pnpm test` loop stays short:
 *
 *     pnpm --filter rho smoke
 *     RHO_VSCODE_SMOKE=1 node --test test/*.test.mjs
 *
 * It skips itself — with a reason — when not requested, when
 * `@vscode/test-electron` is missing, or (download path) when the network is
 * unavailable. `RHO_VSCODE_SKIP_DOWNLOAD=1` reuses the previously downloaded
 * VS Code and skips (rather than going online) when there is none.
 * `RHO_TASK_TRACE=<file>` points the scratch workspace's CLI wrapper at a
 * trace file, for debugging task invocation from the terminal.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL("../", import.meta.url));

const SMOKE_SOURCE = 'fn main() -> i32 {\n  let x: i32 = "text";\n  x\n}\n';

/**
 * The constructor-sugar leg starts from a hole the editor fills: `Map.` is
 * "typed" into the initializer (an applyEdit, the way the lightbulb applies
 * edits — the `type` command flakes on focus), the completion provider offers
 * the sugar's `new()` snippet, accepting it must leave a compiling program.
 */
const CONSTRUCTORS_SOURCE = 'fn main() -> i32 {\n  let m: Map[string, i32] = ;\n  0\n}\n';

/**
 * The impl-block leg starts from an impl that misses one trait method: the
 * lightbulb's default action ("Implement the 1 missing Draw method") must
 * insert a compiling stub and leave a clean program.
 */
const IMPL_SOURCE = [
  'trait Draw {',
  '  fn area(self) -> i32;',
  '  fn name(self) -> string;',
  '}',
  '',
  'struct Point {',
  '  x: i32,',
  '}',
  '',
  'impl Draw for Point {',
  '  fn name(self) -> string {',
  '    "point"',
  '  }',
  '}',
  '',
  'fn main() -> i32 {',
  '  0',
  '}',
].join('\n');

/**
 * The camelCase leg starts from declarations the naming lint (W0202) warns
 * on: the warnings must surface with their code, and the rename quick fixes
 * must apply into a compiling program.
 */
const CAMEL_SOURCE = 'fn Double(n: i32) -> i32 {\n  let Total = n * 2;\n  Total\n}\n\nfn main() -> i32 {\n  Double(3)\n}\n';

/**
 * The std sort/iter leg: a compiling program importing both units and using
 * their real surface — member completion on the typed array value answers the
 * builtin Array methods, `sort.` answers the unit's fns with byCmp and its
 * generic signature, `iter.` answers map/fold/sum, and hover on `sort.byCmp`
 * carries the generic signature plus the module's sign-law doc comment.
 */
const SORT_SOURCE = [
  'import "std/sort";',
  'import "std/iter";',
  "",
  "fn main() -> i32 {",
  "  let xs: Array[i32] = Array.new();",
  "  xs.push(5);",
  "  xs.push(3);",
  "  let asc = sort.byCmp(xs, fn(a, b) => a - b);",
  "  let total = iter.sum(xs);",
  "  asc.get(0) + total",
  "}",
  "",
].join("\n");

/**
 * The method-sugar leg: a compiling program over an imported std unit — a
 * string receiver calling the unit through the method-call spelling. Member
 * completion after `s.` offers the unit's fns as the qualified call with the
 * receiver pre-filled (`text.split(s, sep)`), and hover on the sugar call
 * carries the unit's doc comment. Like the sort/iter leg, this fixture stays
 * clean: the leg waits on nothing, because the completion request reaches
 * the server after the ordered didOpen.
 */
const SUGAR_SOURCE = [
  'import "std/text";',
  "",
  "fn main() -> i32 {",
  '  let s = "a,b";',
  '  let parts = s.split(",");',
  "  parts.len() as i32",
  "}",
  "",
].join("\n");

/**
 * The per-URI diagnostics leg: a root importing a sibling the editor never
 * opens, and the sibling is broken. The root's project walk publishes the
 * finding twice — remapped onto the import line for the root, and at the
 * sibling's own coordinates under the sibling's own URI. Healing the sibling
 * on disk (the real file watcher) clears both.
 */
const IMPORTER_SOURCE = 'import "sibling";\n\nfn main() -> i32 {\n  sibling.broken()\n}\n';
const SIBLING_BROKEN = "pub fn broken() -> i32 {\n  return ghost;\n}\n";
const SIBLING_HEALTHY = "pub fn broken() -> i32 {\n  return 1;\n}\n";

/**
 * The qualified-call rewrite leg: a Bytes receiver calling a method only the
 * imported text unit ships. The E0206 refusal's singular hint names the one
 * qualified spelling, and the lightbulb's rewrite moves the receiver into
 * argument 1 — the no-method voice is gone, and the qualified call's own
 * verdict (the real argument mismatch) stands afterwards.
 */
const QUALIFIED_SOURCE = [
  'import "std/text";',
  "",
  "fn main() -> i32 {",
  "  let b: Bytes = Bytes.new();",
  "  let t = b.split(44);",
  "  return 0;",
  "}",
].join("\n");

/**
 * The slice-view leg: one compiling program over the view shapes — a root
 * slice `xs[0..3]`, a field-path view `img.data[0..2]`, a member call on the
 * view. The runner asks the real providers over it: hover on each view
 * binding names `Slice[i32]`, and the after-dot completion offers the slice
 * surface.
 */
const SLICES_SOURCE = [
  "struct Image {",
  "  w: i32,",
  "  h: i32,",
  "  data: Array[i32],",
  "}",
  "",
  "fn total(v: Slice[i32]) -> i32 {",
  "  let mut acc = 0;",
  "  for x in v {",
  "    acc += x;",
  "  }",
  "  acc",
  "}",
  "",
  "fn main() -> i32 {",
  "  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };",
  "  let xs: Array[i32] = [3, 1, 4, 1, 5];",
  "  let v = xs[0..3];",
  "  let view = img.data[0..2];",
  "  let n = v.len();",
  "  total(v) + total(view) + n",
  "}",
].join("\n");

/**
 * The E0216 leg: the slice-return refusal, with its code and its closing
 * advice as the pinned surface — the diagnostic family's own code arrives in
 * the editor like every other rho code does.
 */
const E216_SOURCE = [
  "fn make(xs: Array[i32]) -> Slice[i32] {",
  "  xs[0..1]",
  "}",
  "",
  "fn main() -> i32 {",
  "  0",
  "}",
].join("\n");

/**
 * The exit-status suite the manifest-less workspace's bare `rho test` task
 * runs in the editor: a std/test Suite whose main returns the suite's exit
 * code — passing, so the executed task must exit 0.
 */
const TEST_SUITE_SOURCE = [
  "// title: editor smoke suite",
  "",
  'import "std/test";',
  "",
  "fn main() -> i32 {",
  "  let s = test.suiteNew();",
  '  let s = test.eqI32(s, "two", 1 + 1, 2);',
  "  if test.failed(s) {",
  "    println(test.report(s));",
  "  }",
  "  test.exitCode(s)",
  "}",
].join("\n");

/**
 * The semantic-surface leg: one compiling program carrying a declared struct
 * and a used one, a discarded statement (W0203) and a float comparison
 * (W0204), and two unannotated `let`s for the inlay hints. The runner drives
 * the editor's own semantic-token, inlay-hint and diagnostic pipelines over
 * it.
 */
const SEMANTICS_SOURCE = [
  "struct Dot {",
  "  x: i32,",
  "}",
  "",
  "fn main() -> i32 {",
  "  let d = Dot { x: 3 };",
  "  let v = d.x;",
  "  v + v;",
  "  let a = 1.5;",
  "  let b = 2.5;",
  "  if a == b { return 1; }",
  "  0",
  "}",
  "",
].join("\n");

/** Where the downloaded VS Code and the scratch workspace live. */
const CACHE_DIR = join(tmpdir(), "rho-vscode-smoke");
const EXECUTABLE_RECORD = join(CACHE_DIR, "executable-path.txt");

const smokeRequested = ["1", "true"].includes(process.env.RHO_VSCODE_SMOKE ?? "");
const skipDownload = process.env.RHO_VSCODE_SKIP_DOWNLOAD === "1";

/**
 * The machine's own VS Code, when there is one: exercising the extension in
 * the editor the user actually runs needs no download. An explicit
 * RHO_VSCODE_PATH wins, then the standard macOS location.
 */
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
 * The real host for a smoke leg: `@vscode/test-electron` and a VS Code
 * executable, resolved exactly once per leg (the machine's own editor when
 * there is one, else the cached or freshly downloaded one), or a skip with
 * the reason. Returns the library and the executable path for `runTests`.
 */
async function realHost(t) {
  let testElectron;
  try {
    testElectron = await import("@vscode/test-electron");
  } catch {
    t.skip(
      "skipped: @vscode/test-electron is not installed. " +
        "Run `pnpm install` in packages/vscode to get the real-host harness.",
    );
    return { testElectron: undefined, executablePath: "" };
  }

  if (!smokeRequested) {
    t.skip(
      "skipped: the real-host smoke is opt-in (it downloads and launches VS Code). " +
        "Run `pnpm --filter rho smoke`.",
    );
    return { testElectron, executablePath: "" };
  }

  let executablePath = "";
  if (skipDownload) {
    executablePath = cachedExecutable() || installedVsCode();
    if (executablePath === "" || !existsSync(executablePath)) {
      t.skip(
        "skipped: RHO_VSCODE_SKIP_DOWNLOAD=1 but no cached VS Code exists. " +
          "Run the smoke once without the variable to download it.",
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
      t.skip("skipped: offline — update.code.visualstudio.com is unreachable, cannot download VS Code.");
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
      t.skip(
        `skipped: downloading VS Code failed, so the real host could not be checked ` +
          `(${reason}). The harness stays in place; CI with network access runs it.`,
      );
      return { testElectron, executablePath: "" };
    }
  }
  return { testElectron, executablePath };
}

/** The launch arguments every smoke leg shares: the scratch workspace and an
 * isolated profile kept out of the repository. */
function hostLaunchArgs(workspace) {
  return [
    workspace,
    "--disable-extensions",
    "--log-tasks",
    // Keep the editor profile out of the repository: the library's own
    // defaults would drop `.vscode-test` into the working directory.
    `--extensions-dir=${join(CACHE_DIR, "extensions")}`,
    `--user-data-dir=${join(CACHE_DIR, "user-data")}`,
  ];
}

describe("real-host smoke (downloads and launches VS Code)", () => {
  it("publishes server diagnostics and completion in a real VS Code", { timeout: 600_000 }, async (t) => {
    const { testElectron, executablePath } = await realHost(t);
    if (executablePath === "") return;

    // A scratch workspace outside the repository holding the broken program,
    // a messy file for format-on-save, a second broken file no editor ever
    // opens (the task/problem-matcher target), a fixable program whose quick
    // fixes (turbofish removal, missing import) the smoke applies for real,
    // the sibling file that export fix imports, an Enter-indent fixture, the
    // std-unit pair (a `json.` surface, an unresolved `import "json";` for
    // the std fix), and a settings file pointing rho.cli.path at a wrapper
    // that runs the real CLI build from this checkout — the shape a
    // `npm install -g @play-rho/cli` install takes.
    const workspace = mkdtempSync(join(tmpdir(), "rho-vscode-smoke-run-"));
    const brokenFile = join(workspace, "broken.rho");
    const messyFile = join(workspace, "messy.rho");
    const unopenedFile = join(workspace, "unopened.rho");
    const fixableFile = join(workspace, "fixable.rho");
    const helperFile = join(workspace, "helper.rho");
    const constructorsFile = join(workspace, "constructors.rho");
    const indentFile = join(workspace, "indent.rho");
    const stdUseFile = join(workspace, "std-use.rho");
    const stdSurfaceFile = join(workspace, "std-surface.rho");
    const stdFixFile = join(workspace, "std-fix.rho");
    const implFile = join(workspace, "impl-gap.rho");
    const camelFile = join(workspace, "camelcase.rho");
    const semanticsFile = join(workspace, "semantics.rho");
    const sortFile = join(workspace, "std-sort.rho");
    const sugarFile = join(workspace, "std-sugar.rho");
    const importerFile = join(workspace, "importer.rho");
    const siblingFile = join(workspace, "sibling.rho");
    const qualifiedFile = join(workspace, "qualified.rho");
    const slicesFile = join(workspace, "slices.rho");
    const e216File = join(workspace, "e216.rho");
    const testSuiteFile = join(workspace, "math.test.rho");
    writeFileSync(brokenFile, SMOKE_SOURCE, "utf8");
    writeFileSync(messyFile, "fn main() -> i32 {\n  let total=1;\n    total+0\n}\n", "utf8");
    writeFileSync(unopenedFile, SMOKE_SOURCE, "utf8");
    writeFileSync(constructorsFile, CONSTRUCTORS_SOURCE, "utf8");
    writeFileSync(indentFile, "fn ready() -> bool {\n  true\n}\n\nfn run() -> unit {}\n\nfn main() -> i32 {}\n", "utf8");
    writeFileSync(stdUseFile, 'import "std/json";\n\nfn main() -> i32 {\n  json.\n}\n', "utf8");
    writeFileSync(stdSurfaceFile, "fn main() -> i32 {\n  json.\n}\n", "utf8");
    writeFileSync(stdFixFile, 'import "json";\n\nfn main() -> i32 {\n  0\n}\n', "utf8");
    writeFileSync(implFile, IMPL_SOURCE, "utf8");
    writeFileSync(camelFile, CAMEL_SOURCE, "utf8");
    writeFileSync(semanticsFile, SEMANTICS_SOURCE, "utf8");
    writeFileSync(sortFile, SORT_SOURCE, "utf8");
    writeFileSync(sugarFile, SUGAR_SOURCE, "utf8");
    writeFileSync(importerFile, IMPORTER_SOURCE, "utf8");
    writeFileSync(siblingFile, SIBLING_BROKEN, "utf8");
    writeFileSync(qualifiedFile, QUALIFIED_SOURCE, "utf8");
    writeFileSync(slicesFile, SLICES_SOURCE, "utf8");
    writeFileSync(e216File, E216_SOURCE, "utf8");
    writeFileSync(testSuiteFile, TEST_SUITE_SOURCE, "utf8");
    writeFileSync(
      fixableFile,
      [
        // `id` is deliberately non-generic: the turbofish quick fix repairs
        // the E0220 refusal (a non-generic callee takes no type-argument
        // list), not the legal explicit arguments of a generic call.
        "fn id(n: i32) -> i32 {",
        "  n",
        "}",
        "",
        "fn main() -> i32 {",
        "  let n = id[i32](5);",
        "  let t = triple(n);",
        "  t",
        "}",
        "",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(helperFile, "pub fn triple(n: i32) -> i32 {\n  n * 3\n}\n", "utf8");
    const cliEntry = join(HERE, "..", "cli", "dist", "cli.js");
    const cliWrapper = join(workspace, "rho-cli-wrapper.sh");
    const trace = process.env.RHO_TASK_TRACE ?? "";
    const traceLines = trace
      ? [
          `echo "=== invoked: $* PATH=$PATH" >> ${JSON.stringify(trace)}`,
          `node ${JSON.stringify(cliEntry)} "$@" >> ${JSON.stringify(trace)} 2>&1`,
          `echo "=== exit: $?" >> ${JSON.stringify(trace)}`,
        ]
      : [`exec node ${JSON.stringify(cliEntry)} "$@"`];
    writeFileSync(cliWrapper, `#!/bin/sh\n${traceLines.join("\n")}\n`, { mode: 0o755 });
    const settingsDir = join(workspace, ".vscode");
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(
      join(settingsDir, "settings.json"),
      JSON.stringify(
        {
          "rho.cli.path": cliWrapper,
          // The Enter-indent leg tests the language configuration's rules, so
          // the indentation inputs they read are pinned: full auto-indent on,
          // indentation never guessed from the (unindented) fixture content.
          "editor.autoIndent": "full",
          "editor.detectIndentation": false,
          "editor.insertSpaces": true,
          "editor.tabSize": 2,
          // The same leg types through `default:type`, which is delivered to
          // whatever code editor holds the DOM focus. VS Code 1.151 spawns an
          // agent-host chat session input (a `chatSessionInput:` document)
          // even with a fresh profile and --disable-extensions, and that
          // input owns the keyboard: every keystroke lands in it and none in
          // the fixture (verified on 1.151.0 and 1.151.1). Disabling the AI
          // surfaces in the scratch workspace keeps the chat input out of
          // the window, so the fixture editor can hold the focus; older
          // hosts ignore the unknown keys harmlessly.
          "chat.disableAIFeatures": true,
          "chat.viewSessions.enabled": false,
        },
        null,
        2,
      ),
      "utf8",
    );
    writeFileSync(
      join(settingsDir, "tasks.json"),
      JSON.stringify(
        {
          version: "2.0.0",
          tasks: [
            {
              label: "rho build unopened (tasks.json)",
              type: "rho",
              command: "build",
              file: "unopened.rho",
              problemMatcher: ["$rho", "$rho-test"],
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );

    try {
      await testElectron.runTests({
        vscodeExecutablePath: executablePath,
        extensionDevelopmentPath: HERE,
        extensionTestsPath: join(HERE, "test", "smoke-runner.cjs"),
        launchArgs: hostLaunchArgs(workspace),
        extensionTestsEnv: {
          RHO_SMOKE_FILE: brokenFile,
          RHO_SMOKE_MESSY: messyFile,
          RHO_SMOKE_UNOPENED: unopenedFile,
          RHO_SMOKE_FIXABLE: fixableFile,
          RHO_SMOKE_HELPER: helperFile,
          RHO_SMOKE_CONSTRUCTORS: constructorsFile,
          RHO_SMOKE_INDENT: indentFile,
          RHO_SMOKE_STD_USE: stdUseFile,
          RHO_SMOKE_STD_SURFACE: stdSurfaceFile,
          RHO_SMOKE_STD_FIX: stdFixFile,
          RHO_SMOKE_IMPL: implFile,
          RHO_SMOKE_CAMEL: camelFile,
          RHO_SMOKE_SEMANTICS: semanticsFile,
          RHO_SMOKE_STD_SORT: sortFile,
          RHO_SMOKE_STD_SUGAR: sugarFile,
          RHO_SMOKE_IMPORTER: importerFile,
          RHO_SMOKE_SIBLING: siblingFile,
          RHO_SMOKE_QUALIFIED: qualifiedFile,
          RHO_SMOKE_SLICES: slicesFile,
          RHO_SMOKE_E216: e216File,
          RHO_SMOKE_TEST_SUITE: testSuiteFile,
          // The server's legend lives in the checkout's built lsp package;
          // the runner decodes the editor's token grid against it.
          RHO_SMOKE_LSP: join(HERE, "..", "lsp", "dist", "src", "handlers.js"),
        },
      });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("activates in a rho.toml project workspace in a real VS Code", { timeout: 600_000 }, async (t) => {
    const { testElectron, executablePath } = await realHost(t);
    if (executablePath === "") return;

    // A manifest project: the other half of the activation promise (the leg
    // above runs a manifest-less folder of standalone files). The checks live
    // in `project-runner.cjs`: activation succeeds, the language server
    // answers over a project file, the task list offers the project's build
    // and test tasks (not per-file builds), and the status bar names the
    // configured CLI's version.
    const workspace = mkdtempSync(join(tmpdir(), "rho-vscode-smoke-proj-"));
    const mainFile = join(workspace, "main.rho");
    writeFileSync(join(workspace, "rho.toml"), '[package]\nname = "smoke-project"\nversion = "0.1.0"\n', "utf8");
    writeFileSync(mainFile, SMOKE_SOURCE, "utf8");
    const cliEntry = join(HERE, "..", "cli", "dist", "cli.js");
    const cliWrapper = join(workspace, "rho-cli-wrapper.sh");
    writeFileSync(cliWrapper, `#!/bin/sh\nexec node ${JSON.stringify(cliEntry)} "$@"\n`, { mode: 0o755 });
    const settingsDir = join(workspace, ".vscode");
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(
      join(settingsDir, "settings.json"),
      JSON.stringify(
        {
          "rho.cli.path": cliWrapper,
          // The same AI-surface disabling the manifest-less leg carries: the
          // 1.151 host spawns an agent-host chat session input that competes
          // for the window, and the leg needs a plain editor session.
          "chat.disableAIFeatures": true,
          "chat.viewSessions.enabled": false,
        },
        null,
        2,
      ),
      "utf8",
    );

    try {
      await testElectron.runTests({
        vscodeExecutablePath: executablePath,
        extensionDevelopmentPath: HERE,
        extensionTestsPath: join(HERE, "test", "project-runner.cjs"),
        launchArgs: hostLaunchArgs(workspace),
        extensionTestsEnv: {
          RHO_PROJECT_MAIN: mainFile,
        },
      });
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
