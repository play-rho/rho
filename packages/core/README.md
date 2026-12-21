# @play-rho/core

The rho toolchain's runtime package. Core is **what the compiler emits calls
to**: the allocator, the reference counting, the object headers, the
containers' layouts, the string encoding, the template formatting, the trap
record and the shadow stack, plus the collection and text primitives every
rho program's lowered code reaches. The placement law (spec/abi.md
chapter 1): **the environment provides nothing here.** Every environment
service — I/O, time, randomness, graphics, audio — crosses a declared
extern group or the WASI subset, never a core call, so a static build's
import section names only the host surfaces the program's own shape needs.

## What ships today

The runtime is a documented interface, not yet a separately linked library.
Every compiled module embeds its own copy of the bodies — a static
application build is one wasm whose imports are only the declared WASI
subset and extern groups, loadable with a hand-written import object and
nothing rho-specific (spec/abi.md chapters 6 and 9). The package's version
is the toolchain's (spec/versions.md's one-version law), and the surface
those embedded bodies implement is this package's documented surface:

- `SURFACE.md` — the generated core surface record: the runtime registry
  (the fixed runtime's call graph and the demand-included families), the
  boundary a static build shows the host, and the fixed low-memory
  constants, all read from the emitter's own tables so the record cannot
  drift from what the compiler ships. Regenerate with
  `node tools/gen-core-surface.mjs` from the repository root; the
  freshness pin in `test/` fails the suite when the file drifts.

The layouts and the wire contract the functions implement are spec/abi.md's
law (chapters 2–5), proven by the conformance suite
(`tools/abi-conformance.test.mjs`): a static artifact loads from
hand-written WASI shims alone, and rich values cross under the ownership
law through the boundary allocators.

## What ships in rho

The method surface's rho source is `builtins/mod.rho` — compiled into
every module the toolchain builds — and the bootstrap core is
`no_core/mod.rho`: the heap layer itself (the object header, the size
classes, the free lists, the bump, the release law, the leak counter)
spelled in rho over the core route's raw vocabulary, the address
primitives, the trap vocabulary and the RC layer's own entry points the
checker resolves only inside the runtime's own source. A module built on
the bootstrap core instantiates from plain JavaScript with the empty
import object and nothing rho-specific on the page
(`tools/core-no-core.test.mjs`); `spec/internals/core-builtins.md` carries
the census and the laws.

## What lands next

The dynamic `rho.core` shape has landed: a library built with
`rho build --lib` imports its runtime from a core instance — a build in
the provider mode exports this surface (the registry helpers, the four
runtime globals, the shared memory, and the `__rho_core_version() -> i64`
identity), and the generated loader instantiates the library against it
(spec/abi.md chapters 6, 9 and 10). The extraction is organizational — the
emitted bytes of an ordinary build are unchanged. Still planned, keeping
the same promise while the surface's home moves: the method dispatch
lowering through this package's rho source (the instruction intrinsics it
waits for are named in the internals census), the cross-module link, and
the `[host]` build tiers. A loader does not live in this package and none
is planned here: loading is the host's job, specced in spec/abi.md
chapter 9.
