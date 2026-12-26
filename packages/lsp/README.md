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

Before the packages are on a registry, a checkout consumes them as tarballs:
name this tarball and its three dependencies (the cli, the compiler and the
shared resolver it depends on) in one global install — npm resolves the
`^0.1.0` ranges against the sibling tarballs named in the same command:

```sh
npm install -g /tmp/rho-packs/play-rho-lsp-<version>.tgz \
               /tmp/rho-packs/play-rho-cli-<version>.tgz \
               /tmp/rho-packs/play-rho-compiler-<version>.tgz \
               /tmp/rho-packs/play-rho-resolver-<version>.tgz
```

The packs and the whole eleven-tarball recipe live in the root README's
[The tarballs until the registry](../../README.md).

## What it serves

Diagnostics, hover with types and signatures, go to definition (across
`import "file";` boundaries), completion that answers for the position —
after a dot the receiver's impl methods and built-in collection methods with
concrete type arguments; where a type is written only types, a trait among
them as the `dyn Trait` item; after `dyn`, in a bound and after `impl` the
trait names — signature help at call sites, inlay hints printing the
checker's resolved type after each unannotated `let` binding, document
symbols, document links over the import paths, folding ranges, document
highlights, references, rename (with `prepareRename`, across the project's
files) and whole-document formatting that follows the same contract as
`rho fmt`: a comment the formatter cannot place leaves the text untouched.

On top of that: semantic tokens (a small, honest legend driven by the real
token stream and the analysis tables), quick fixes whose every edit is exact —
the `f[T](x)` turbofish removal, a rename to a single close candidate, and an
`import "file";` insertion when exactly one sibling file exports the name
(or, when the directory offers no exporter, one file under the document's
project dependency roots, spelled the way the build routes it:
`import "geom/vec";`) —
selection ranges along the AST spine, range formatting of the enclosing
declaration (spliced only when proven byte-identical to a whole-document
format), workspace symbols over the open projects,
`workspace/didChangeWatchedFiles` (editing an imported-but-closed file
republishes every open importer's diagnostics), and the refactorings: organize
imports (sort by module path, drop the exact duplicates and the unused — a
binding name no identifier use reads, token stream and interpolation parts
included — and add the missing through the auto-import search, an unresolved
module-shaped use answered by exactly one sibling of its stem, the builtin
std unit, or exactly one dependency-routed file; the doc comment above the
block stays), inline variable (single-use bindings, a purity requirement
the refusal states when it is not met,
refusals that read as rules), extract variable (one expression — a selection
or a caret's innermost cover — into a `let` above its statement, numbered
past anything the fn or module binds, refusing when no statement list hosts
the binding or a read is not visible there), extract function (statements of
one block into a fn above, free reads as parameters, write-through reads
spelled `mut`, an escaped binding or the tail expression returned) — each
one's result tested through the real compiler — call hierarchy
(`prepareCallHierarchy` with `incomingCalls` across the import closure and
the reverse importers, and `outgoingCalls` through the checker's call
records), and `textDocument/implementation`: the impl blocks a trait name, a
`dyn Trait` type position or a trait-typed binding answers with.

## The debugger: rho-dap

The package also ships `rho-dap` — the Debug Adapter Protocol adapter over
the instrumented build (`debug = "full"` in rho.toml): breakpoints by source
line (verified against the statement sites the `rho_debug` section spells),
step in/over/out, the locals panel reading the frame shadow block, evaluate
for the frame's visible locals, and the module's stdout streamed as output.
The debuggee runs in a worker thread (the step hook parks in
`Atomics.wait`); VS Code launches it through the
[rho extension](https://github.com/play-rho/rho/tree/master/packages/vscode)
(`"type": "rho"` launch) or any DAP client. The session core and the
protocol layer are Node-free modules (`@play-rho/lsp/debug-session`,
`@play-rho/lsp/debug-dap`, `@play-rho/lsp/debug` for the section decoder) —
the seam the playground's debugger panel shares.

## Library use

The server entry (`@play-rho/lsp`) speaks JSON-RPC over stdio; its runtime
dependencies are `@play-rho/compiler`, `@play-rho/cli` and
`@play-rho/resolver` (the shared manifest grammar the server's project walk
reads — the same resolution order `rho` applies). The pure analysis behind
hover, completion, document symbols, references, rename and diagnostics is
imported from `@play-rho/lsp/analysis`: it is free of Node APIs and takes the
compiler as a parameter, so an embedder (the playground, an editor extension)
gets the same answers as the server.

## License

[MIT](./LICENSE)
