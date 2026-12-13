# @play-rho/playground

Framework-free building blocks for the
[rho playground](https://play-rho.github.io/rho/playground/) — the browser
editor for [rho](https://github.com/play-rho/rho), a small WebAssembly-first
programming language. No framework, no Node-only APIs: everything here runs in
a plain page or worker.

What it provides:

- **Program runner** — compile rho to WebAssembly in the page and execute it in
  a worker with a time limit; stdin and stdout flow over WASI preview1.
- **Exports panel** — one row per exported `pub fn`, with the exact signature
  the module's `rho_abi` section records, an input per scalar parameter and a
  Run button that calls the export on a fresh instance; a wasm section reader
  for the module's size breakdown and a `.wasm` download helper come with it.
- **Syntax highlighter** — a tokenizer-driven highlighter for rho source.
- **Code editor** — a textarea-based editor with the highlighter, an outline
  panel and the language services: type-aware completions, hover, diagnostics
  and formatting (via `@play-rho/lsp/analysis`).
- **Share links** — encode a program into a URL fragment and decode it back.

The pieces are plain functions and small classes; bring your own rendering
where you want it. See the repository README for the full tour and the
[site package](https://github.com/play-rho/rho/tree/master/packages/site) for
the pages these blocks are built into.

## Install

```bash
npm install @play-rho/playground
```

## License

[MIT](./LICENSE)
