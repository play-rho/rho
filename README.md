# rho

A statically typed, WebAssembly-first programming language with deterministic reference-counted memory management.

## Goals (0.1.x)

- **Target**: Standard WebAssembly (linear memory + WASI), runnable on `wasmtime`, Node.js, and browsers.
- **Memory Model**: Deterministic reference counting (Perceus/ARC-style IR pass) with object headers reserving both `strong_rc` and `weak_rc` from day one, keeping the IR and memory semantics portable to future native backends.
- **Types**: Full Wasm numeric coverage (`i32`, `i64`, `f32`, `f64`), `bool`, `byte`, `char`, `string`, `unit`, algebraic data types (`struct`, `enum`), generics, traits, `weak[T]`, and built-in collections (`Array[T]`, `Map[K, V]`, `Set[T]`, `Bytes`, `Option[T]`, `Result[T, E]`).
- **Ecosystem First**: 0.1.x is implemented in TypeScript under the `@play-rho/*` npm scope to deliver fast iteration, a responsive LSP, VS Code support, and a browser Playground. Self-hosting is planned for 0.2.x once the language stabilizes.

## Workspace Layout

- `packages/compiler` (`@play-rho/compiler`) — Pure TypeScript compiler core (zero Node-only dependencies; runs in both Node.js and browsers).
- `packages/cli` (`@play-rho/cli`) — The `rho` CLI (`build`, `run`, `test`, `fmt`, `check`).
- `packages/lsp` (`@play-rho/lsp`) — Language Server Protocol implementation.
- `spec/` — Concise language specification.

## Quick Start

```bash
pnpm install
pnpm build
pnpm test
```

## License

MIT
