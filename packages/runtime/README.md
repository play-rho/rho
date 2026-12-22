# @play-rho/runtime

The rho toolchain's runtime package: the wire protocol the generated glue
shares, written once. `rho build --web` (and the vite/esbuild/webpack
plugins) emit glue that imports its machinery from this package instead of
re-implementing it inline, so a consumer gets:

- **Module-level error classes** — `RhoOOM`, `RhoExit`, `RhoAbiMismatch`,
  `RhoFeatureUnsupported`, `RhoRuntimeError` — catchable with `instanceof`
  and named in the generated `.d.ts`, instead of classes declared inside a
  `load()` a consumer cannot reach.
- **The load gate and the one `rho_abi` section reader** —
  `readRhoAbiVersion` walks the section headers the bounded way; a module
  built for another ABI version (or carrying no section where one is
  required) refuses with `RhoAbiMismatch`, naming both versions.
- **Compile once, instantiate many** — `compileRhoModule` answers a
  `WebAssembly.Module`; `instantiateModule` accepts bytes, a compiled
  module, or a `Response` (streamed when the engine supports it, buffered
  otherwise). Every instance carries its own linear memory, heap and leak
  counter.
- **The WASI streams shims** (`wasiStreams`) — `fd_write`, `fd_read` and
  `proc_exit` under the full span law: every span checked inside linear
  memory before anything moves, EBADF on any lie, the count cell written
  only on success, and the streaming decode and short-read remainder that
  make a program behave identically under every host.
- **The view machinery** (`makeViews`, `isDetached`) — one cached
  `DataView`/`Uint8Array` pair per memory, rebuilt whenever a grow replaces
  the buffer; a typed array over a detached buffer is refused by name,
  never read as empty.
- **The import-boundary codec** (`makeImportCodec`) and the **composite
  descriptor walk** (`makeCompositeWalk` with the ABI tables) — the rich
  extern halves and the struct/enum/Option/Result check/build/read trio.
- **Default bindings for std's system services** — `rho_clock`
  (`performance.now`, `Date.now`), `rho_securerandom`
  (`crypto.getRandomValues`, chunked past the one-call cap) and `rho_log`
  (`console`, the level rank mapped to the console method). A browser
  consumer of a `std/clock`, `std/securerandom` or `std/log` library needs
  no shim; an entry under `options.imports` overrides the default.

The package is browser-compatible by construction: no Node-only APIs. Its
major version tracks the `rho_abi` format version the loaders gate on.

Everything is proven by tests that compile real modules and run them —
this package's suite pins the machinery, and the cli boundary suites drive
every boundary value kind through a real compiled module's memory.
