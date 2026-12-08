# rho — Agent & Development Rules (0.1.x)

## Architecture & Scope

- **Host Language (0.1.x)**: TypeScript (`pnpm` workspace under `@play-rho/*`). Self-hosting is deferred to 0.2.x.
- **Compilation Target (0.1.x)**: Standard WebAssembly (linear memory + WASI). No native assembly backends in 0.1.x.
- **Runtime**: Unit tests execute in-process via `WebAssembly.instantiate` in Node.js; WASI/performance integration tests run via external `wasmtime`.
- **Memory Model**: Linear memory with deterministic RC inserted by a dedicated IR pass (`rc-insert`), verified by an IR balance checker. Heap object headers reserve both `strong_rc` and `weak_rc` fields from day one.
- **Browser Compatibility**: `@play-rho/compiler` must remain free of Node-only APIs (`fs`, `path`, `child_process`) so `@play-rho/playground` can bundle it directly.

## Repo Conventions

- Default branch is `master`. Previous exploration lines are archived at `backup/first-pass` and `backup/second-pass`.
- Write all commit messages, code comments, and documentation in English.
- Keep build and unit test feedback loops under a few seconds (`pnpm build && pnpm test`).
