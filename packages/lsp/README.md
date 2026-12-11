# @play-rho/lsp

The language server for [rho](https://github.com/play-rho/rho), a small
WebAssembly-first programming language, and the Node-free analysis module the
browser playground shares with it.

## Install

```bash
npm install -g @play-rho/lsp
```

This installs the `rho-lsp` executable. Point the
[rho VS Code extension](https://github.com/play-rho/rho/tree/master/packages/vscode)
at it (setting `rho.lsp.path`), or drive it yourself over JSON-RPC on stdio.

## What it serves

Diagnostics, hover with types and signatures, go to definition (across
`import "file.rho";` boundaries), completion that answers for the position —
after a dot the receiver's impl methods and built-in collection methods with
concrete type arguments; where a type is written only types, a trait among
them as the `dyn Trait` item; after `dyn`, in a bound and after `impl` the
trait names — document symbols, document highlights, references, rename (with
`prepareRename`, within the open document) and whole-document formatting that
follows the same contract as `rho fmt`: a comment the formatter cannot place
leaves the text untouched.

## Library use

The server entry (`@play-rho/lsp`) speaks JSON-RPC over stdio and has no
runtime dependencies beyond `@play-rho/compiler`. The pure analysis behind
hover, completion, document symbols, references, rename and diagnostics is
imported from `@play-rho/lsp/analysis`: it is free of Node APIs and takes the
compiler as a parameter, so an embedder (the playground, an editor extension)
gets the same answers as the server.

## License

[MIT](./LICENSE)
