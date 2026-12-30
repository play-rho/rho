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
  `proc_exit` with every span checked inside linear memory before anything
  moves, `EBADF` on any span that lies about the memory, the count cell
  written only on success, and the streaming decode and short-read
  remainder that make a program behave identically under every host.
- **The view machinery** (`makeViews`, `isDetached`) — one cached
  `DataView`/`Uint8Array` pair per memory, rebuilt whenever a grow replaces
  the buffer; a typed array over a detached buffer is refused by name,
  never read as empty.
- **The import-boundary codec** (`makeImportCodec`) and the **composite
  descriptor walk** (`makeCompositeWalk` with the ABI tables) — the rich
  extern halves and the struct/enum/Option/Result check/build/read trio.
- **The core instance** (`createCore` / `loadCore`) — the shared runtime a
  dynamic library loads against. The package ships the toolchain's core
  provider wasm as its `core.wasm` asset (this package's build compiles it
  from the same compiler and verifies its identity pair against the
  toolchain's constants); `createCore()` instantiates one core instance
  over it with default WASI streams shims and injectable
  `bytes`/`write`/`read`/`imports`/`memory`, reading and compiling the
  bytes once per realm (`loadCoreModule()` hands back that compiled
  module) and answering a fresh instance per call — independently
  published libraries default to one core instance (one shared heap) per
  library, all served by the same bytes. `coreVersionOf()` splits the
  identity export's packed pair, and the `RHO_CORE_MAJOR`/`RHO_CORE_MINOR`
  constants name the pair this package's shipped bytes answer. This is the
  integration surface a host that owns the runtime uses: create one core,
  hand it to every library loader's `options.core`, and the libraries
  compose over one heap; the loaders of a `rho build --lib --shared`
  package call `createCore` themselves when their `options.core` is
  omitted, so a consumer needs no runtime import at all. A bundler build
  must serve the package's `core.wasm` beside the bundle (the same
  sibling-asset rule every generated library glue keeps), or hand the core
  bytes to `createCore({ bytes })` explicitly.
- **Default bindings for std's system services** — `rho_clock`
  (`performance.now`, `Date.now`), `rho_securerandom`
  (`crypto.getRandomValues`, chunked past the one-call cap) and `rho_log`
  (`console`, the level rank mapped to the console method). A browser
  consumer of a `std/clock`, `std/securerandom` or `std/log` library needs
  no shim; an entry under `options.imports` overrides the default.

- **The threads tier's worker pool** (`spawnRhoWorkerPool`) — the browser
  counterpart of `rho run --workers N`: N workers in 1..64
  over one compiled module and one shared `WebAssembly.Memory`, spawned
  before the caller runs `main`, each worker instantiating the same
  module against the same memory and calling the designated
  `workerMain(workerId: i32)` entry, every verdict landing in
  `pool.joined`, `pool.ready` settling once every worker holds its
  instance, and `pool.terminate()` for the failed-main path (parked
  workers nobody notifies must not hang the page past its own failure).
  WHY `pool.ready` COMES FIRST: a worker's bootstrap — the
  Blob URL's script fetch — is the page's main thread's own task, so a
  `main` that runs immediately after the spawn and spins on
  worker-produced flags (a busy `while atomic.loadI32(flag) == 0 {}`)
  never yields, the fetch never services, the workers never boot — the
  run livelocks. Await `ready` before the first main call (the generated
  glue's `workers` option does exactly that); a main that runs on a
  worker thread (the playground's execution worker) has no such
  starvation, and awaiting there is harmless.
  The memory is created from the module import's own limits
  (`readSharedMemoryImport` reads them back out of the bytes), or handed
  in by a caller that already owns one (the generated glue's). The
  worker script is an inline Blob — no extra asset, no bundler
  assumptions — and a module importing host functions beyond
  `rho.memory` and the WASI trio refuses by name, because a JS function
  cannot cross postMessage. A page needs cross-origin isolation
  (COOP/COEP response headers) to hold the `SharedArrayBuffer` the
  pool shares; a Node host runs the CLI's own pool instead.

The package is browser-compatible by construction: no Node-only APIs. Its
major version tracks the `rho_abi` format version the loaders gate on, and
its release is the toolchain release of the same number.

## Install

```bash
npm install @play-rho/runtime
```

You rarely type the install line yourself: the glue a `--shared` library or
a bundler plugin emits declares this package, and npm installs it with the
library. A host that drives the runtime directly installs it explicitly.

## Use

The integration surface a host that owns the runtime uses is one call:
create a core, hand it to every library loader's options, and the libraries
compose over one heap.

```js
import { createCore, coreVersionOf } from "@play-rho/runtime";

const core = await createCore(); // one core instance: the shared heap and globals
console.log(coreVersionOf(core).major); // the rho_core surface version the libraries gate on
```

`createCore()` reads and compiles the package's `core.wasm` once per realm
and answers a fresh instance per call; every loader generated by
`rho build --lib --shared` accepts it as `options.core`. A bundler build
must serve the package's `core.wasm` beside the bundle, or hand the bytes
to `createCore({ bytes })` explicitly.

## The host boundary: copy vs view

An array crosses the boundary one of two ways, in either direction. The
copy rule is the default and every view is an opt-in on top of it; the
boundary's own measured cost, taken over the generated glue (the record
is the boundary probe's `lab/results/hostboundary-<date>.json` — the
date in the name is the take's; only the within-record ratios are
claims, and the machine, the load at the take's start and each arm's
timed region are the record's own fields and method note):

| | IN (host feeds the module) | OUT (module answers the host) |
| --- | --- | --- |
| **copy** (the default) | validation, one allocation, the bytes copied in — a plain host `TypedArray` never aliases module memory (two linear memories; this is the one copy the wasm model permits for host-owned bytes) | the answer's payload copied out into a fresh JS-owned typed array; the root released |
| **view** (the `[web.views]` opt-in) | a live view passed to a table-configured parameter hands the module-side window over — no allocation, no copy; the ownership transfers to the module for the call and the view dies as a view | a real typed array over the answer's payload region in module memory — no copy out, host-owned until `release(view)` |

The measured ratios (copy wall / view wall; above 1.0 the view is
cheaper): the boundary's own crossing — a one-cell kernel fed from a
plain host array beside the same call fed a live view — reads 44.2x at
1,048,576 cells and 1.45x at 4,096; the memory-bound sum kernel reads
1.13x in and 1.57x out at the million-cell size and near parity at 4,096
(1.21x / 0.98x — the out view's reads and release ride inside its
timing, the copy arm's ride outside; the record's method note spells the
asymmetry). The view path is as deterministic as the copy path: wasm
linear memory never moves, there is no garbage-collector interaction,
and every event that ends a view — a growth detaching the buffer
(`byteLength` reads 0), `release(view)` recycling the region, a heap
reset that refuses while a view is live, the instance's disposal — is an
explicit call. What still copies, and why: a plain host array, a
kind-mismatched or foreign view, every position the manifest did not
configure, and the shapes with no JS typed array (`Array[bool]`, the
element-heap collections, strings). The lifetime rules live in
`spec/abi.md`'s view-rules block; the runtime's own face is
`readBytes`/`readArray`'s `"view"`/`"copy"` modes and `checkSpan`, each
held by this package's tests against real compiled modules
(`test/views-boundary.test.mjs`).

Everything here is exercised by tests that compile real modules and run
them, every boundary value kind included, so the statements above are the
behavior you get, not aspirations.
