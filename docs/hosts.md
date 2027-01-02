# The host matrix

One rho source delivers every artifact path the toolchain ships, and each
path answers to the host it exists for. The sample that proves the rule is
[examples/projects/multihost](../examples/projects/multihost/) — one
project, one entry module, whose exports carry every boundary kind the
component ABI accepts (scalars, bool, string, a record, a variant, an
option, a result, a tuple) plus the allocator's live count. The harness
that builds that sample once and drives every host is
`tools/multihost.test.mjs`: it packs and installs the library package,
bundles it with vite, esbuild and webpack, runs the bundles in Node and in
headless Chrome, drives the component under wasmtime, and reads the WASI
command's exit status. Every claim below is one of that harness's checks.

## The artifact paths

| Command (inside the project) | Artifacts | The hosts that take them |
| --- | --- | --- |
| `rho build --lib --out dist` | `<name>.wasm`, the glue `<name>.js`, `<name>.d.ts`, `<name>.abi.json`, the generated `package.json` | Node and every browser — the glue as-is, or bundled: vite (the plugin's installed-package path), esbuild, webpack |
| `rho build --component -o <out>.wasm` | the component binary plus its WIT world (a `.wit` file on a library build, the resolver's directory layout on the command face) | wasmtime and the component hosts |
| `rho build -o <out>.wasm` | the WASI command — a static module exporting `main`, the `_start` wrapper, every `pub fn` and the `__rho_live_objects` leak counter | wasmtime run and every WASI engine; the Node shim instantiates it directly |

The builds compose: the same project runs all three (the multihost sample
runs `--lib` into `dist/`, `--component` and the plain command into one
`artifacts/` directory).

## The npm library package

The lib build's default is the standalone shape: one static wasm carrying
its own runtime, the glue initializing it once at import, the module
object at the default export, one direct named export per exported member
beside the named `load<Name>` — no options, no core anywhere. The package
document carries no toolchain marker: the shape is what the entry is, and
the wasm's own `rho_abi` section is the ABI record. The dynamic-core shape
stays a flag away: `rho build --lib --shared` ships a module importing the
shared `rho.core` surface behind a callable loader whose `core` option is
optional — a load without one acquires the default core through the
`@play-rho/runtime` package the skeleton declares, an explicit core
staying the override, one runtime serving every library built this way —
and `--both` adds the explicit-core loader beside it at `./core`.

```sh
cd <project>
rho build --lib --out dist
cd dist && npm pack
```

A consumer installs the tarball and imports the package — the named loader
with no options, or the module object and its members directly:

```js
import { loadMultihost, MultihostRhoError } from "multihost";

const m = await loadMultihost(); // a fresh validated instance — no options
m.greet("host");           // "hello, host" — strings cross as JS strings
m.widen(1229782938247303441n); // 3689348814741910323n — i64 answers bigint
m.dot({ x: 3.0, y: 4.0 }, { x: 1.0, y: 1.0 }); // 7 — records cross as objects
m.label({ tag: "Named", f0: "wing" });         // "wing" — variants as tagged unions
m.maybe(3);                // "positive" — Option reads None as null
await m.divide(8, 2);      // 4 — a Result's Ok resolves
m.divide(1, 0);            // throws MultihostRhoError, payload "division by zero"
m.minmax(9, 2);            // [2, 9]
m.liveCount();             // 0 — the leak probe
m.liveObjects();           // 0 — the exit-time leak counter
```

The module object rides the default export with the members beside it:
`import m, { MultihostRhoError } from "multihost"` spells the same calls
through the instance the import initialized.

The guarantees the harness checks: `tsc --strict` accepts a bare-specifier import
against the shipped `.d.ts` and refuses a mis-typed call; the exact program
tsc accepts is the program Node runs; every call leaves
`liveObjects() === 0`.

### The view-life rules: how long a zero-copy view is yours to read

A byte-buffer result crosses as a copied `Uint8Array` by default; under the
manifest's `[web.views]` opt-in it crosses as a zero-copy view — the exact
typed class over module memory — **valid until a call that may grow memory,
host-owned until `release(view)`**. Read it as "until the next call into the
module", and know every event that ends an ordinary view, because linear
memory growing is only one of them:

- **Linear memory grows** — a large parameter allocation, a grow the module
  makes. The `ArrayBuffer` the view rode detaches (`byteLength` reads 0);
  the glue re-wraps its own views over the grown memory, and a view handed
  out after the call sits over the memory current at that call's end.
- **A buffer's block moves when an alias grows it** — the module keeps a
  `Bytes` and pushes through it across your calls. The buffer's payload
  reallocates; the region your view names belongs to someone else, and the
  bytes there are no longer yours to read.
- **A freed block is reused by the next allocation of its class** — after
  your `release(view)` the allocator takes the block back, and a host that
  reads past `release` reads the next occupant's bytes.
- **A heap reset ends every view** — the reset frees the very memory every
  view wraps, so the call that would reset refuses by name while any view
  is live.
- **The instance's disposal ends every view** — the memory goes with the
  instance a view wraps; a host holds the instance while any of its views
  lives.

A module built with `fixed-memory` has removed the first class only; no
view is durable for its sake. A host that must hold a buffer across calls
takes the numeric handle's `pin()` — it answers the long-lived view
over a buffer nothing can resize, move or free, in a build whose linear
memory cannot detach it; in a plain growing-memory build it answers
`NdError.NotPinnable`, naming the build flag (the view rules in
`spec/abi.md` state what the glue implements; the numeric surface's
design record, `spec/internals/numeric-surface.md`, section 17, states
them for the numeric stack).

### The window path: feeding a kernel from module memory, both directions

The `[web.views]` table's `argN` keys open the IN direction: a parameter
configured that way accepts one of the module's own live views as the
window — the call passes the module-side region itself, no allocation and
no copy — and the ownership transfers to the module for the call (the
glue's registry drops the entry, so a later `release(view)` on the
transferred wrapper is refused by name). A plain host typed array at a
configured parameter still copies in once, exactly as before; `true`
(whole-export) configurations keep that copy rule too — the window path is
the explicit table keys' alone. The loop a tensor-feeding consumer runs
is then: make the window once (a view-mode result), write the round's
bytes into it (`.set()` — a bulk memcpy into module memory), call the
kernel with the view. An in-place kernel that hands the region back as a
view-mode result returns the window, and the steady state crosses with no
copy in either direction and no allocation after the first. A kernel that
consumes its input makes the window a one-call window — recreate it per
call, never unsound.

The boundary's own cost, measured over this surface (the record is the
boundary probe's `lab/results/hostboundary-<date>.json` — the date in the
name is the take's; every row is a within-record ratio of arms measured in
the same process and rounds, and the machine, the load at the take's start
and each arm's timed region are the record's own fields and method note —
quiet-machine re-takes precede quoting absolutes):

| pair (copy wall / view wall) | n = 1,048,576 | n = 4096 |
| --- | --- | --- |
| crossing (`head`, one cell) | 44.2x | 1.45x |
| in (`total`, memory-bound sum) | 1.13x | 1.21x |
| in, write+call (bytes change each round) | 1.03x | 1.18x |
| out (`fill`, copy-out vs view) | 1.57x | 0.98x |

Above 1.0 the view path is cheaper. The out row's view arm carries its
strided reads and its release inside the timing while the copy arm reads
outside its own — the honest reading at 4096 is parity, not a regression
(the record's method note spells the asymmetry). What still copies, and
why: a plain host array (two linear memories — the one copy the wasm
model permits for host-owned bytes), a kind-mismatched view, a foreign
instance's view, every position a manifest did not configure, and the
shapes with no JS typed array (`Array[bool]`, the element-heap
collections, strings).

Every bundler consumes the installed package as a plain ESM dependency —
no marker, no redirect: the import resolves through the package's ordinary
`exports`, and the shipped entry IS the served flavor.

- **vite** — a JS/TS import resolves through the package's `exports`; the
  shipped entry is a bundler-consumable ES module whose wasm rides a
  `new URL('./<name>.wasm', import.meta.url)` sibling read — vite turns
  that into a build asset, and the dev server serves the file beside the
  module (SSR externalization loads the shipped entry natively; a browser
  dev session rides the dependency optimizer). No compile step touches the
  package; the wasm it ships is the wasm the app runs. Build with a
  relative `base` when the output should also run from disk. An explicit
  `.rho` import keeps its compile path.
- **esbuild and webpack** — the same rule: the shipped glue answers (the
  standalone package initializes at import and rides the module object)
  and reads its sibling `<name>.wasm` at run time (Node `fs`, browser
  `fetch`), so a browser bundle serves the wasm beside the bundle.

## The component face

```sh
rho build --component -o <out>.wasm
```

The flag needs the offline `wasm-tools` embed (`RHO_WASM_TOOLS` names an
explicit path; a missing binary is a named refusal, never a skip). The
compile injects the canonical lift/lower adapters and `cabi_realloc`,
generates the WIT world from the module's `rho_abi` section — the same
export table the `.d.ts` reads, so the world and the declarations cannot
disagree — and wraps the pair into the component binary. A program's
`main` lifts as the world's `wasi:cli/run` entry point (exit status 0 is `Ok`); a
library build declares no run entry. The component face refuses a module that
imports WASI (the command body must be I/O-free to ride this face).

wasmtime drives the api face with the WAVE syntax; the multihost sample's
world spells:

```wit
package play-rho:multihost@0.1.0;

interface api {
  record vec2 { x: f64, y: f64 }
  variant shape { dot, named(string) }
  add: func(a: s32, b: s32) -> s32;
  widen: func(v: s64) -> s64;
  divide: func(a: s32, b: s32) -> result<s32, string>;
  minmax: func(a: s32, b: s32) -> tuple<s32, s32>;
  live-count: func() -> s32;
  // … both, shrink, greet, dot, label, maybe
}
```

```sh
wasmtime run --invoke 'add(2, 3)' multihost.component.wasm                 # 5
wasmtime run --invoke 'greet("wasmtime")' multihost.component.wasm        # "hello, wasmtime"
wasmtime run --invoke 'dot({x: 3.0, y: 4.0}, {x: 1.0, y: 1.0})' …         # 7
wasmtime run --invoke 'label(named("wing"))' …                            # "wing"
wasmtime run --invoke 'maybe(3)' …                                        # some("positive")
wasmtime run --invoke 'divide(1, 0)' …                                    # err("division by zero")
wasmtime run --invoke 'minmax(9, 2)' …                                    # (2, 9)
wasmtime run --invoke 'live-count()' …                                    # 0
wasmtime run multihost.component.wasm                              # exit 0 — the command export
```

Every call round-trips bit-exactly through the WAVE text (the shortest
round-trip spelling of an f64 is the value's own bits; an i64 past 2^53
answers exact), and the leak probe rides the api face itself — the same
live count every other host reads — so a host without a module-level probe
still answers it. The command export's run calls the allocating exports and
reads that probe before it answers, so its exit 0 is the multi-call leak
check in one host run.

The canonical ABI's option encoding spells none=0/some=1; rho's own
Option object numbers Some first, and the component face's adapter carries
the mapping in exactly one place (the crossing), so a host reads the
canonical arms whatever the module's internals number. `Result` needs no
mapping: ok/err match on both sides.

wasmtime does not load npm glue — its path is the component and the WASI
command. wasmtime's own discovery rides the repo's helper (`RHO_WASMTIME`
names a binary; the harness skips by name when none answers, as does the
build when `RHO_WASM_TOOLS` resolves nothing).

## The WASI command

```sh
rho build -o multihost.wasm
wasmtime run multihost.wasm   # exit status = main()'s value: 0
```

The module imports only `wasi_snapshot_preview1.proc_exit`. The Node shim
instantiates the built bytes against that one import and calls `main`
directly — the status and the leak counter are the same guarantees the in-process
engine applies:

```js
const { instance } = await WebAssembly.instantiate(bytes, {
  wasi_snapshot_preview1: { proc_exit: () => { throw new Error("proc_exit"); } },
});
instance.exports.main();                    // 0 — the documented exit status
instance.exports.__rho_live_objects();      // 0 — the command ends clean
```

The sample's command body is I/O-free (one source must build on the
component face too, and that face refuses a WASI import); the status is
the documented answer: 0 when every internal probe holds, 1 otherwise.

## The shared memory's view: `spanView`

A threads build (`[build].features = ["threads"]`) imports its linear
memory as a SHARED memory and exports it — one `WebAssembly.Memory` whose
`buffer` reads back as a `SharedArrayBuffer`, the same object every worker
instance runs against. Bulk data resident in that memory has a published
host view, `@rho-libs/kernels`' `shared` unit's `spanView`: the entry
module spells the one-line wrapper the export is,

```rho
import "kernels/shared";

pub fn spanView(span: shared.NdSpan) -> i32 {
  shared.spanView(span)
}
```

and names `[abi] canonical = "flat"` in the manifest, so the span crosses
as its four scalar words (`base`, `byteLen`, `generation`, `arena`) — the
raw exports call's own arity and the generated glue's plain-object
argument name the same four fields. A live span answers its base address;
a stale span (the arena handed the bytes out again; the refusal follows
the `shared` unit's frame-base rule) answers **0** — the one refusal the
raw word boundary can spell. The embedder cuts its typed array over the
shared memory at the answered address with the span's byte length and the
row's own typed-array class, and that view's bytes ARE the bytes the
workers wrote — no wasm-side copy, no host-side copy
(`tools/shared-arena.test.mjs` is the leg: every cell verified through a
`Float32Array` over the buffer, in-process):

```js
const base = instance.exports.spanView(base_, byteLen_, generation_, arena_);
if (base === 0) throw new Error("stale span");
const view = new Float32Array(memory.buffer, base, byteLen / 4);
```

**The access rules are stated, not implied**: the host writes a span only
while no worker runs on it, and reads what a worker published only after
the publish-then-flag hand-off (the flag's notify included); any other
host access while workers run is a data race, and this document names it
as one. A host drops its view when it returns a span to the arena; a
view kept over a reused span is memory, not a lease — it reads the new
occupant's bytes. The arena's lifetime and reuse rules, the typed
refusals and the ordering contract are the `shared` unit's own
documentation and `spec/reference/atomics.md`'s shared-spans section.
The engines that run the shared memory are the engine matrix's
threads-yes rows; a plain wasmtime refuses the shared memory at
instantiate, so the component and WASI command paths never carry one —
the atomics-only copying fallback (std/parallel's pool) is the host
shape for a refused engine, whose cost the committed timing record
(`lab/results/sharedbuf-arena.json`) names beside the arena path's.

## The sample's own pins

The example project pins its values in code
(`examples/projects/multihost/src/multihost.test.rho`, a `std/test` suite
`rho test` judges by exit status), and the harness holds every host to the
same numbers — one source, every host, one set of values.
