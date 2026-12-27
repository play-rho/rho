# rho — language support for Visual Studio Code

Syntax highlighting, snippets, a language server, and build/test tasks for the
[rho programming language](https://github.com/play-rho/rho) — a small, statically
typed language that compiles to plain WebAssembly.

## Features

**Editing**

- Syntax highlighting for `.rho`, kept in step with the compiler's own lexer,
  types and operators by the test suite.
- Editor conveniences from the language configuration: comment toggling
  (`//`, `/* */`), bracket auto-closing and surrounding, indent-on-open-brace,
  folding (the language server adds the declaration bodies to the foldable
  ranges), and `///` continuation on Enter.
- Snippets for the shapes every program starts with — `fn`, `pub fn`, `main`,
  `struct`, `enum`, `trait`, `impl` (inherent and `impl Trait for Type`),
  `match`, `for`, `loop`, `const`, a `*.test.rho` entry point, and a
  recording test suite over the toolchain's `std/test` unit. Every snippet
  expands into code that type-checks and is already in the formatter's
  canonical form — no snippet ever inserts code `rho fmt` would rewrite, and
  the test snippets spell today's toolchain (`import "std/test";`, the
  `// title:` header `rho test` names runs by).

**Language intelligence** (powered by the `rho-lsp` language server, which the
extension starts and talks to over stdio)

- Live diagnostics as you type, with the exact message the compiler prints.
  A problem inside an imported module surfaces twice: on the import line that
  pulled it in, and — under the module's own URI, at its own coordinates — on
  the imported file itself, so the Problems panel lists a broken module under
  itself even while it stays closed.
- Semantic highlighting from the language server's real parser: keywords,
  types, functions, methods, fields, variables (mutable ones marked), if they
  resolve — an unresolved name stays uncolored rather than miscolored.
- Quick fixes for the diagnostics that have a mechanical repair: the
  `f[T](x)` turbofish removal, a rename to a single close candidate, an
  `import "file";` insertion when exactly one sibling file exports the
  name — or, when the directory offers no exporter, one file under the
  project dependency roots, spelled the way the build routes it
  (`import "geom/vec";`) — and an unresolved `import "json";` re-spelled
  to the toolchain's unit (`import "std/json";`). When a method call's
  receiver has no method but exactly one imported unit ships the name as a
  free function, the E0230 refusal carries a one-click rewrite of the dot
  call into the qualified call with the receiver first
  (`b.split(44)` → `text.split(b, 44)`); an impl block that misses trait
  methods gets an **Implement the N missing methods** action whose stub
  bodies compile.
- Hover: signatures for functions, fields, variants and built-ins; a `std`
  unit's fn carries the unit's doc comment with it.
- Go to Definition — within a file, to imported modules, and into the files
  that declare a qualified item (`vec.Vec3`, `geom.Color.Red`).
- Go to Declaration, Go to Type Definition, the Type Hierarchy
  (`prepare` → supertypes/subtypes) and the Call Hierarchy (incoming and
  outgoing calls — who calls this, and what it calls). rho has no forward
  declarations, so Go to Declaration answers the same declaration Go to
  Definition does, and the type surfaces root on types: a struct
  literal's type prepares, its traits answer as supertypes, and a
  trait's implementors answer as subtypes — across the project's files.
- Go to Implementation — on a trait (its declaration, a `dyn Trait`
  type, a trait bound or an impl header, or a trait-typed binding's use)
  answers the impl blocks that implement it, across the project's files.
- Document links: an import's path is a clickable link to the file it
  resolves to — `vec.rho` or `vec/mod.rho` beside the document, or the
  file under a project dependency's root, routed the way the build
  resolves it. An unresolved import keeps its diagnostic and gets no
  link.
- Inlay hints: the inferred type (`: T`) after every unannotated `let`,
  and the parameter names (`name:`) before each argument of a resolved
  call — quiet on single-argument calls and where overload resolution is
  uncertain, so a hint never guesses (`rho.inlay.typeHints` /
  `rho.inlay.parameterHints`).
- Find All References across the project's files.
- Rename (F2) with prepare support, across the whole project.
- Highlight Occurrences, with reads and writes told apart.
- Completions for keywords, built-in types, the document's own symbols and
  imported items; traits are offered where a `dyn Trait` type is expected.
  After a dot, an imported unit's fns whose first parameter accepts the
  receiver are offered as the qualified call with the receiver pre-filled
  (`s.` with `import "std/text";` offers `text.split(s, sep)`) — the
  discovery path for the method-call spelling. A name the prefix matches
  that exactly one sibling file `pub`-exports is offered with the
  `import "file";` line riding inside the same completion, so picking the
  item inserts the import with it; a file the document already imports is
  never offered again.
- Signature help (`(` or `,` inside a call): the callee's signature with
  the active parameter marked — plain calls, unit-qualified calls
  (`text.split(`) and method calls (`p.area(`) alike — with an impl
  method's `self` left out of the shown parameters, so they line up with
  the call's arguments.
- Outline (symbol view) for functions, structs with their fields, enums with
  their variants, traits and impl blocks.
- Workspace symbol search (`#` in the quick open) over every open project's
  files, matching by fuzzy subsequence.
- Expand Selection grows along the AST — token, expression, statement,
  declaration, file.
- Formatting (Shift+Alt+F) through the canonical formatter. The formatter
  never loses a comment: when a comment would have to move, formatting
  refuses and the document is left alone. Selection formatting (Format a
  Range) formats the enclosing declaration, spliced only when proven
  byte-identical to a whole-document format. The
  [prettier plugin](https://github.com/play-rho/rho/tree/master/packages/prettier-plugin-rho)
  answers the same bytes — both call the same canonical formatter.
- Format on save is on by default for rho documents (see `rho.format.onSave`).
- Editing an imported-but-closed `.rho` file on disk republishes every open
  importer's diagnostics (the extension watches `**/*.rho`).

**Building and testing**

- A `rho` task type. Where a `rho.toml` manifest exists, **rho build** and
  **rho test** project tasks appear in the task list (and under the
  `rho: Build Project` / `rho: Run Tests` commands); in a manifest-less
  folder, one single-file **rho build** task per top-level `.rho` file, and
  a bare **rho test** task when `*.test.rho` suites exist under the folder —
  `rho test` with no paths runs every suite under the current directory,
  manifest or not, and refuses when none exists, so the task is offered only
  when the run would find one. The commands run in the folder the focused
  document belongs to, so a multi-root workspace builds the project you are
  looking at, and a manifest-less folder falls back to the focused file.
- Five command entry points, one per CLI subcommand: `rho: Build Project`,
  `rho: Check Project`, `rho: Run Tests`, `rho: Run Project` and
  `rho: Format Project` (each runs the best matching task — project task
  where a manifest is reachable, the focused file otherwise; `rho fmt`'s
  bare form searches the folder the way `rho test` does, and the editor's
  Format Document stays the separate, buffer-only formatter). A command
  whose CLI cannot be reached starts nothing: the troubleshooting dialog
  names the failure and offers the fixes, instead of a terminal printing
  "command not found".
- The `$rho` problem matcher maps the compiler's
  `file:line:col: error[CODE]: message` output onto the Problems panel with
  exact positions, and `$rho-test` maps a failing test's located line
  (`✘ <title> — <reason> at file:line:col` — the location a trapped run's
  reason carries; the title from the test's `// title:` comment) the same
  way. Both are attached to the tasks the
  extension provides automatically; when you write your own tasks, add
  `"problemMatcher": ["$rho", "$rho-test"]`.
- The **Testing panel** lists every `*.test.rho` the CLI names
  (`rho test --list`, re-listed as test files come and go). Run plays each
  file's `rho test <file>` with the output streamed into the run and the
  exit status as the verdict; Debug launches the file under the `rho`
  debugger (the instrumented build via rho-dap — see Debugging).
- A status bar item shows the rho toolchain version; clicking it opens a
  quick pick over build, check, test, run, format and language-server
  commands. When the CLI is missing it turns into a `rho not found` warning
  that offers the install command (`npm install -g @play-rho/cli`) and opens
  the `rho.cli.path` setting.

## Requirements

- **The rho toolchain**, for anything beyond plain syntax highlighting:

  ```
  npm install -g @play-rho/cli     # the rho command: build, run, test, fmt
  npm install -g @play-rho/lsp     # the rho-lsp language server
  ```

  Both are optional but strongly recommended; without `rho-lsp` the editor
  works as a highlighting-only experience and the extension tells you how to
  fix it (once, in an actionable message — not on every keystroke).

- VS Code 1.85 or newer.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `rho.lsp.enabled` | `true` | Enable the rho language server (`rho-lsp`). Read when the server starts — run `rho: Restart Language Server` after changing it. |
| `rho.lsp.path` | `"rho-lsp"` | Path or command name for the language server executable. |
| `rho.lsp.args` | `[]` | Additional command-line arguments passed to `rho-lsp`. |
| `rho.lsp.changeDebounceMs` | `200` | How long (in milliseconds) a burst of edits waits before the changed document is sent to the language server; a request flushes what is pending, so an answer is never computed from stale text. Read when the server starts — a restart applies a change, no reload needed. |
| `rho.inlay.typeHints` | `true` | Show the inferred type (`: T`) after every unannotated `let` binding. Pushed to the server as it changes. |
| `rho.inlay.parameterHints` | `true` | Show the parameter name (`name:`) before each argument of a resolved call; single-argument calls and uncertain overload sites stay quiet regardless. Pushed to the server as it changes. |
| `rho.lint.disabled` | `[]` | The lint codes (W02xx) whose diagnostics the language server drops from its publishes — the only suppression knob; no inline ignore directive or suppression file exists. Changing it republishes every open document. |
| `rho.format.enabled` | `true` | Let the language server format rho documents (Format Document, range formatting and format-on-save). |
| `rho.cli.path` | `"rho"` | Path or command name for the rho CLI, used by the build/check/test/fmt/run tasks and the status bar. |
| `rho.dap.path` | `"rho-dap"` | Path or command name for the `rho-dap` debug adapter executable (the bin `@play-rho/lsp` ships). |
| `rho.dap.args` | `[]` | Additional command-line arguments passed to `rho-dap`. |
| `rho.format.onSave` | `true` | Format rho documents with the language server every time they are saved (the formatter refuses to drop comments). |
| `rho.statusBar.enabled` | `true` | Show the rho toolchain version in the status bar. Changing this takes effect after a window reload. |

The extension also sets itself as the default formatter for `[rho]` documents,
so a plain `"editor.formatOnSave": true` formats rho files out of the box.

## Commands

| Command | What it does |
| --- | --- |
| `rho: Restart Language Server` | Stops and starts `rho-lsp` (under a progress notification); pick it after changing `rho.lsp.*` settings. |
| `rho: Build Project` | Runs the best matching `rho build` task (project or the active file). |
| `rho: Check Project` | Runs `rho check` the same way — diagnostics without writing output files. |
| `rho: Run Tests` | Runs the best matching `rho test` task. |
| `rho: Run Project` | Runs the best matching `rho run` task (the project's entry, or the focused file outside a project). |
| `rho: Format Project` | Runs the best matching `rho fmt` task (the project-wide file search, or the active file where no manifest is reachable). |
| `rho: Show Toolchain Menu` | Quick pick over build, check, test, run, format and language-server commands. |
| `rho: Troubleshoot Toolchain` | Reports the CLI probe: healthy (with the version), or the failure with the install command and the `rho.cli.path` setting as fixes. |
| `rho: Resolve Debug Adapter` | Answers the `rho-dap` executable a `rho`-type debug launch resolves (VS Code calls it when a debug session starts; running it from the palette has no visible effect). |

The five task commands refuse to start a task the CLI cannot run: the
troubleshooting dialog explains instead of a dead terminal.

## Debugging

The extension contributes the `rho` debug type: a launch configuration runs
`rho-dap` (the Debug Adapter Protocol adapter `@play-rho/lsp` ships), which
compiles the program with the instrumented build (`debug = "full"`), stops at
breakpoints by source line — a breakpoint may carry a condition (a small
comparison over the frame's visible locals; the iterations the condition
refuses never stop, and a condition that cannot parse is refused up front) —
steps in/over/out, shows the spilled locals in the variables panel with
their values, lets you edit a visible local's value in the panel
(`setVariable`, the write the run's later output carries), and streams the
program's stdout. The adapter is found
the same two ways as `rho-lsp`: the sibling `@play-rho/lsp` build in a
workspace checkout, or `rho-dap` on the PATH (`rho.dap.path` / `rho.dap.args`
to point elsewhere).

```json
{
  "type": "rho",
  "request": "launch",
  "name": "Debug rho program",
  "program": "${workspaceFolder}/app.rho",
  "stopOnEntry": false
}
```

The debuggee runs in its own worker thread (the stop hook parks in
`Atomics.wait`), so the editor stays live while the module is paused. The
language guide's Debugging card carries the user-facing story, including the
`--wasmtime` refusal that pins an instrumented build to the in-process
engine.

## Tasks

Tasks have type `rho` with one required property:

```jsonc
// .vscode/tasks.json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "rho build (verbose)",
      "type": "rho",
      "command": "build",
      "args": ["--initial-pages", "16"],
      "problemMatcher": ["$rho", "$rho-test"],
      "group": { "kind": "build", "isDefault": true }
    },
    {
      "label": "rho test one file",
      "type": "rho",
      "command": "test",
      "file": "json.test.rho",
      "problemMatcher": ["$rho", "$rho-test"]
    }
  ]
}
```

`command` is one of `build`, `check`, `test`, `fmt`, `run`; `file` optionally
narrows the command to one target — a `.rho` source, or a compiled `.wasm`
module for `run` (`rho run target/app/app.wasm`); `args` are appended
verbatim. Without a `file`, the command runs project-wide — the CLI finds the
enclosing `rho.toml` manifest by walking up from the workspace folder, exactly
like on the command line.

The tasks the extension provides carry their group (`build` for build and
run, `test` for test) but never `isDefault` — that flag cannot be set through
the task API, so making one the default is a `tasks.json` concern, as the
example above shows. With a default build task in place, VS Code's
**Run Build Task** keybinding (Cmd+Shift+B / Ctrl+Shift+B) runs it without
asking; without one, the keybinding offers the list of rho build tasks.

## How the servers are found

Both executables are resolved the same way: the configured name is looked up
on `PATH` unchanged, so a global npm install works as-is.

- `rho.lsp.path` (default `rho-lsp`) names the **language server**. In a
  workspace checkout of the rho repository, the sibling
  `packages/lsp/dist/src/server.js` is used instead, run with the extension
  host's own Node.js — so repository development always exercises the local
  build.
- `rho.cli.path` (default `rho`) names the **CLI** the tasks and the status
  bar use. Point it at a wrapper script if your `rho` needs an interpreter.

Diagnostics about launch failures go to the `rho Language Server` output
channel, and a missing binary surfaces once as an actionable message.

## Known issues and limitations

- The language server analyzes the open document plus what it imports from
  disk. Problems inside an imported module surface on the import line that
  pulled it in and under the module's own URI at its own coordinates (an
  open module owns its panel entry — the root's disk walk never overwrites
  it); a module the server has not seen yet keeps exact positions available
  through `rho check --diagnostics json`.
- Formatting is whole-document (like `rho fmt`). A comment the printer cannot
  place cancels the format instead of moving or dropping it — split the
  comment or move it above the construct.
- Format on save runs through the same formatter; a document that cannot be
  formatted is saved unchanged, and the Problems panel explains why.
- `rho run`/`rho test` runs are task executions in the terminal — stdin goes
  to the task terminal, like any other CLI task.

## Development and tests

From a checkout of the repository:

```
pnpm install
pnpm build
pnpm --filter rho test     # headless suites
pnpm --filter rho smoke    # the real-host smoke (see below)
```

- `test/grammar.test.mjs` — manifest and TextMate grammar, checked against
  the compiler's lexer and type checker.
- `test/tm-tokenize.test.mjs` — the same grammar driven through the real
  tokenizer engine VS Code runs (vscode-textmate + vscode-oniguruma) over
  the newer shapes: slice views, field-path views, `dyn Trait`, match
  patterns and string interpolation.
- `test/language-config.test.mjs` — the indentation rules, kept in step with
  the formatter and the playground's indent twin.
- `test/snippets.test.mjs` — every snippet expanded through the real
  compiler: it must type-check and already be formatter-canonical.
- `test/tasks.test.mjs` — task definitions and discovery over real layouts,
  the command handlers' folder/target choice and their refusal when the CLI
  cannot be probed, and the `$rho` matchers pinned against the real CLI's
  failing and passing `build`/`test` output.
- `test/toolchain.test.mjs` — the version probe against real processes
  (healthy, missing, failing, hanging), the cached probe the commands and
  the status bar share, and the status bar rendering.
- `test/extension.test.mjs` — the client module against the real spawned
  server with a stand-in VS Code API (handshake, diagnostics, hover,
  definition, references, symbols, rename, format-on-save, restart under a
  progress notification with the debounce re-read, the troubleshooting
  command, and the code-action echo carrying the diagnostic's code), with
  the registered command set checked against the manifest.
- `test/server.test.mjs` — `resolveServerCommand` against real layouts, plus
  a raw LSP JSON-RPC conversation with the spawned `rho-lsp`.
- `test/smoke.test.mjs` — a real VS Code (your installed one when present,
  otherwise a downloaded stable build) running the full editing experience:
  diagnostics, completions, hover, outline, references, definition, the
  quick fixes applied for real (the E0230 qualified-call rewrite among
  them), the slice-view shapes, format-on-save on disk, `rho build` and
  `rho test` tasks mapping the real CLI's output onto Problems, and the
  status bar version.

The smoke test is opt-in (`pnpm --filter rho smoke`); it prefers
`RHO_VSCODE_PATH` or the standard macOS VS Code location and only downloads
when no local editor is found.

## License

MIT — see [LICENSE](LICENSE).
