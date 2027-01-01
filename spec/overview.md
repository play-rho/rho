# rho 0.1.x Language Overview

> **Status.** This page is the language tour and the map of the
> specification. The rules live in the reference sections (`spec/reference/`),
> and the contributor-facing law prose — the memory model, the compiler
> pipeline, the diagnostics registry, the module boundary — lives in
> `spec/internals/`. Everything those sections state is compiled and run by
> the test suite; nothing is marked "planned" that exists. `docs/status.md`
> is the complete, tested list of what works — one line per claimcheck probe
> — and `tests/syntax/` holds one runnable index program per documented
> construct, compiled, run and leak-checked by `tools/syntax-index.test.mjs`;
> `spec/reference/syntax.md` is the construct-to-program map.

## Design principles

1. **WebAssembly first.** The compiler emits clean, standard WebAssembly modules with linear
   memory. Output goes through WASI preview1 `fd_write`; input through `fd_read`. The IR and the
   memory model stay portable (the charter, `spec/charter.md`).
2. **Deterministic memory management.** Reference counting (Perceus/ARC style), inserted
   and verified in a dedicated IR pass. Heap objects carry an 8-byte header
   (`strong_rc: u32`, `weak_rc: u32`), so `Weak[T]` needs no layout of its own; freed memory is
   recycled through a size-class free list, and the drop walk is iterative, so dropping depth is
   bounded by linear memory, not by the embedder's call stack. The full law — the allocator, the
   free list, the drop stack, the growth refusal — is `spec/internals/memory.md`.
3. **Orthogonal, low-noise syntax.** Expression-oriented (`if`, `match` and blocks are
   values), immutable by default (`let` versus `let mut`), no `null`, no exceptions
   (`Result[T, E]` with `?`).
4. **Tooling is part of the language.** An error-recovering parser, exact source spans and
   mandatory type annotations on top-level functions, so editors get many diagnostics at once
   and can check a file quickly. The parser also enforces a nesting-depth limit, so a
   pathologically deep expression is reported as a normal compile error instead of
   overflowing the compiler's stack.

## The tour

A program is a root file whose `main` returns the exit status; imports pull in modules by
name, and a project's `rho.toml` routes them (`spec/reference/modules.md` for the whole
program-and-modules law, `spec/internals/abi.md` for the compiled module's boundary with its
host).

Values are typed and annotated where the checker cannot infer: the primitives with their one
implicit conversion (the lossless widening), the composite types (`struct`, `enum`, tuple,
trait), the collections (`Array`, `Map`, `Set`, `Bytes`), and the data-layout shapes — `value
struct`, fixed arrays `[T; N]`, slices, inline enums — that keep data in plain wasm locals
instead of on the heap (`spec/reference/types.md`).

Statements are expressions: `if`, `match` and blocks yield values; `for` iterates ranges,
arrays, strings, bytes, maps and sets with optional index and pair bindings; `loop` hands a
value out through `break EXPR`; patterns bind in `match`, `if let`, `while let`,
`let ... else` and destructuring (`spec/reference/statements.md`).

Errors are values: `Result[T, E]` with `?` returning the failure to the caller, `Option[T]`
with the same method surface, and `From` impls bridging error types at the `?` crossings —
declared beside the generics and trait machinery they ride (`spec/reference/generics.md`).

Mutability is a binding property: `let mut` at the declaration, every write through the
binding rooted at a mutable place, from field writes to builtin mutators to `mut self`
methods (`spec/reference/types.md`, the one-mutability law).

Closures capture by value (mutable captures box into a shared cell), method values close over
a receiver copy, and `dyn Trait` boxes a concrete value behind a vtable for erased dispatch
(`spec/reference/statements.md`, `spec/reference/generics.md`).

The toolchain around the language: `rho fmt` reprinting deterministically
(`spec/reference/formatting.md`), the builtin method surface the compiler resolves and the
editors complete (`spec/reference/builtins.md`), the diagnostics registry behind every code
(`spec/internals/diagnostics.md`), and the pipeline that turns source into wasm
(`spec/internals/pipeline.md`).

## Where everything lives

- `spec/reference/` — the language's rules, one page per area: `syntax.md` (generated from the
  syntax index's inventory: every construct and the program that pins it), `types.md`,
  `statements.md`, `generics.md`, `modules.md`, `builtins.md` (generated from
  `rho doc --builtins`'s machinery), `formatting.md`, `async.md` (the asynchronous calls:
  the callback form and `async fn` + `await` under one delivery law), `atomics.md` (the
  threads tier's shared region and its atomic orderings), `realtime.md` (the
  `#[real_time]` allocation-free contract), `stdlib.md` (the behavioral notes the std doc
  comments link to).
- `spec/internals/` — the contributor-facing law: `memory.md` (the memory model),
  `pipeline.md` (the compiler pipeline and the emitter analyses),
  `optimization-ir.md` (the optimizer's architecture decision record: the structured-SSA
  optimization IR, its declared laws, and the migration order), `numeric-surface.md` (the
  numeric surface's design record: the index, range and operator laws, the dtype table and
  the protocol traits' names, the error matrix and enums, the rounding and performance
  contracts, the tensor container format, and the shared-memory design the threads
  path's owning units implement against (`std/atomic` and the kernels library's
  `shared` unit)), `diagnostics.md` (the code
  registry and its allocation policy), `abi.md` (the module boundary: exports, imports,
  WASI), `primitives.md` (the runtime primitives' table), `core-builtins.md` (the builtin
  method surface the compiler emits calls to, and its move into rho source),
  `security-review.md` (the
  boundary's standing review: what the host trusts, the hostile-module probes, the fixed
  holes and the accepted risks).
- `spec/style.md` — the style guide the formatter and the lints enforce.
- `spec/versions.md` — the package and std versioning rules, the `rho_abi` versioning law, and open release decisions.
- `spec/roadmap.md` — the stage-by-stage plan.
- `spec/charter.md` — the charter: positioning, principles and the language's behavioral laws.
- `docs/errors.md` — the generated errors page (one anchor per diagnostic code).
- `docs/status.md` — the generated Status page (one line per claimcheck probe).
