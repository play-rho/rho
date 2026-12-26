# @play-rho/playground

Building blocks for the
[rho playground](https://play-rho.github.io/rho/playground/) — the browser
editor for [rho](https://github.com/play-rho/rho), a small WebAssembly-first
programming language. The core (compile, run, exports, share links) is
framework-free and runs in a plain page, a worker or Node.js; the editor
modules use [CodeMirror 6](https://codemirror.net/) and are browser-only.
No Node-only APIs anywhere: the site bundles it for the browser as-is.

What it provides:

- **Program runner** — compile rho to WebAssembly in the page and execute it
  on the calling thread (`compileProgram`/`executeProgram`/`runProgram`);
  stdin and stdout flow over WASI preview1, and a trap is decoded to its
  `line:col` against the source. The site wraps this runner in a worker it
  terminates on a time limit — the composition untrusted-edit pages want.
- **Exports panel** — one row per exported `pub fn`, with the exact signature
  the module's `rho_abi` section records, an input per scalar parameter and a
  Run button that calls the export on a fresh instance; a wasm section reader
  for the module's size breakdown and a `.wasm` download helper come with it.
- **Syntax highlighter** — a tokenizer-driven highlighter for rho source.
- **Code editor** — a [CodeMirror 6](https://codemirror.net/) editor with the
  highlighter, a quick-fix strip and the language services: type-aware
  completions, hover, diagnostics, formatting and the document symbols a page
  builds its outline from (via `@play-rho/lsp/analysis`). The CodeMirror
  pieces are re-exported here, so a page depends on this package alone, not
  on CodeMirror directly.
- **Share links** — encode a program into a URL fragment and decode it back.

The pieces are plain functions and small classes; bring your own rendering
where you want it. See the repository README for the full tour and the
[site package](https://github.com/play-rho/rho/tree/master/packages/site) for
the pages these blocks are built into.

## Install

```bash
npm install @play-rho/playground
```

Before the packages are on a registry, a checkout consumes them as tarballs:
this package depends on `@play-rho/compiler` and `@play-rho/lsp` (their
tarballs install in the same npm command, so the inter-package `^0.1.0`
ranges resolve against the siblings), plus the CodeMirror packages from the
registry as usual. The full recipe (packing with pnpm, all six public
packages) lives in the root README's
[The tarballs until the registry](../../README.md).

## License

[MIT](./LICENSE)
