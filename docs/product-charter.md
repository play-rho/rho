# rho product charter — small, complete, and embeddable

**Status**: product direction accepted 2026-11-13. This document states
intent, not current implementation status. The release gates remain in
[`roadmap/phase-w-0-4-register.md`](roadmap/phase-w-0-4-register.md).

## The product sentence

rho is a small, statically typed, AOT-compiled language for building
native executables, native C-ABI libraries, and WebAssembly components
from one core language. Its product advantages are a low ceremony
toolchain, explicit runtime behavior, reproducible builds, small
components, and straightforward embedding in existing systems.

"Small" describes the number and interaction of language concepts. It
does not excuse missing platform, interoperability, diagnostic, or
operational capabilities required by the supported workloads.

## Why a user chooses rho

The advantage is the combination, not a claim that another language
cannot implement each individual property.

| Alternative | Where it remains stronger | The rho proposition |
| --- | --- | --- |
| Rust | Peak control and performance, mature crates, large production deployments | Go-like day-to-day simplicity without user-written lifetime parameters; a small toolchain and small Wasm artifacts; straightforward embedding. rho must not become Rust with different spelling |
| Go | Services, concurrency, standard library, deployment, ecosystem | No global GC runtime, no nil, exhaustive sum types, small Wasm components, and first-class C-library import/export without a cgo-shaped runtime boundary |
| Zig/C | Platform control, comptime, C integration, minimal runtime | A safe ordinary-code subset, algebraic data types, structured errors, and integrated package/test tooling |
| Lua/JavaScript | Dynamic extension development, distribution, host ecosystems | Static types, AOT artifacts, defined panics, reproducible builds, and native/Wasm reuse |

rho does not win by claiming superior peak runtime performance. It must
be fast enough on measured target workloads while winning on learning,
iteration, artifact size, embedding, and operational predictability.
The published benchmark table remains honest about current gaps.

## Supported product shapes

1. **Native tools and services**: CLI programs, agents, batch jobs, and
   services with real filesystem, process, network, cancellation,
   diagnostics, and profiling behavior.
2. **Native libraries**: rho code imported through C and exported as a
   stable C ABI, including callbacks and explicit ownership.
3. **Embedded user logic**: rules, transformations, workflows, and
   plugins running with declared host capabilities and resource limits.
4. **Wasm components**: portable components with generated host/guest
   bindings; the existing WASI and pure-export faces remain supported.

The initial non-goals are kernels, drivers, hard real-time systems, and
support for every platform or calling convention. A supported target
must be complete for its advertised workload; an unsupported capability
must be visible before deployment whenever the target model permits it.

## Native C ABI is ecosystem infrastructure

The native C lane is a 0.4.0 release blocker, not an optional advanced
feature. It lets rho consume mature libraries and lets existing C, Rust,
Go, and Python hosts embed rho before a large rho-native ecosystem
exists. The detailed integration contract lives in
[`design/interoperability.md`](design/interoperability.md).

## Simplicity without incompleteness

A small rho release may omit higher-kinded types, higher-rank trait
bounds, generic associated types, trait specialization, and a general
procedural-macro system. Generic traits, associated types, supertraits,
and trait objects remain useful and supported.

Those omissions require usable alternatives: derive/code generation for
serialization, views rather than lifetime-polymorphic APIs, and C/WIT
binding generation for interoperability. A missing feature is acceptable
only when the supported user task has a complete path.

The core language should retain its expression forms, exhaustive match,
`Option`/`Result`/`?`, closures, generics, `defer`, and formatter. Public
APIs must not expose compiler implementation accidents, meaningless
success booleans, string-only errors, hidden large copies, or legal alias
operations that invalidate library invariants.

## Production evidence

The product direction is proven by external workloads, not by feature
count or self-hosting alone:

1. a native CLI using a real C library such as SQLite or zlib;
2. a rho dynamic library called by C and at least one higher-level host;
3. a Wasm plugin with declared capabilities, limits, and generated host
   bindings;
4. a native service or job with real I/O, timeout, cancellation, and
   failure handling.

Release readiness also includes debugging, profiling, package locking,
offline/vendored builds, supply-chain metadata, security response,
platform support tiers, migration documentation, and compatibility
review. [`production-plan.md`](production-plan.md) owns the detailed
release evidence; [`evolution.md`](evolution.md) owns compatibility.
