# @play-rho/vscode

Syntax highlighting and language-server support for rho in Visual Studio Code.

## What it provides

- **Syntax highlighting** comes from `syntaxes/rho.tmLanguage.json`. A test keeps its
  keywords, types and literals in step with the compiler's lexer.
- **Language features** (diagnostics, hover, go to definition, completion) come from the
  `@play-rho/lsp` server (`rho-lsp`), which the extension starts and talks to over stdio
  with hand-rolled JSON-RPC framing — no `vscode-languageclient` dependency.
- A `rho: Restart Language Server` command and the `rho.lsp.enabled`, `rho.lsp.path` and
  `rho.lsp.args` settings.
- The extension is not published to the Marketplace yet.

## How the server is found

`resolveServerCommand` (`src/serverCommand.ts`) decides what to spawn:

- **In a workspace checkout**, `packages/vscode` sits next to `packages/lsp`, so the
  default `rho.lsp.path` (`rho-lsp`) runs the sibling build
  `packages/lsp/dist/src/server.js` with the extension host's own Node.js
  (`ELECTRON_RUN_AS_NODE=1`).
- **Anywhere else** the configured command is looked up on `PATH` unchanged, so a globally
  installed `rho-lsp` (the bin of `@play-rho/lsp`) — or any custom path with
  `rho.lsp.args` — is used as given. When a `PATH` lookup fails, the extension's output
  channel (`rho Language Server`) says so and points at the settings.

The extension activates on `onLanguage:rho`, and its providers register for the `rho`
document selector, matching the language contributed in `package.json`.

## Tests

`pnpm test` in this package runs three headless suites:

- `test/grammar.test.mjs` — the manifest and the TextMate grammar, checked against the
  compiler's lexer and type checker.
- `test/extension.test.mjs` — the client module against the real spawned server, with a
  small stand-in for the VS Code API (handshake, diagnostics, hover, definition,
  completion, restart, shutdown).
- `test/server.test.mjs` — `resolveServerCommand` against real directory layouts, plus a
  raw LSP JSON-RPC conversation with the spawned `rho-lsp` over real stdio frames
  (initialize capabilities → publishDiagnostics for a broken program → shutdown → clean
  exit).

### Real-host smoke test

The extension is additionally validated inside a real VS Code: `test/smoke.test.mjs`
downloads a stable VS Code (into the OS temp dir, never into the repository), launches it
with `@vscode/test-electron`, loads the extension from this checkout, opens a `.rho` file
with a deliberate type error, and asserts that a `rho` diagnostic and completion items
arrive through the real editor APIs (`test/smoke-runner.cjs` runs inside the extension
host).

The download makes it opt-in, so plain `pnpm test` skips it:

```
pnpm --filter rho smoke     # or: RHO_VSCODE_SMOKE=1 node --test test/smoke.test.mjs
```

The smoke test skips itself with a reason when `@vscode/test-electron` is missing or the
network is unavailable. `RHO_VSCODE_SKIP_DOWNLOAD=1` reuses the VS Code copy downloaded by
an earlier run instead of going online (it skips when there is none).

## Try it from the repository

1. `pnpm install && pnpm build`
2. Open the repository in VS Code and press `F5` ("Run the rho extension"). A second
   window opens with the extension loaded.
3. Open a `.rho` file there, for example `examples/01-fibonacci.rho`.

Inside the repository the extension runs the language server from its build output,
`packages/lsp/dist/src/server.js`. Anywhere else it starts the command named by the
`rho.lsp.path` setting (`rho-lsp` by default); `rho.lsp.enabled` turns the server off.
