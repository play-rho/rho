# Function references: the probe, the verdict, the landed static-closure lever

Todo item 20's codegen row names two levers: "typed function references
instead of integer table indices" and "non-capturing closures as plain
function references". This lane probed both on the repo's two engines,
recorded the verdicts fresh, landed the one lever the engines carry today —
the static immortal closure pool behind `[build].static-closures` — and
left the typed-references representation staged, with the measured ceiling
that decides when to land it.

Records: `lab/results/funcref-probe.json` (the fresh engine matrix), the
prior lane's A/B (`lab/results/funcref-node.json`,
`lab/results/funcref-wasmtime.json`, harness `lab/funcref-ab.mjs`), and
this lane's lever measurement (`lab/results/static-closures-ab.json`,
harness `lab/static-closures-ab.mjs`). Compiler tests:
`packages/compiler/test/static-closures.test.ts`.

## The probe verdicts (fresh, 2026-12-21)

One hand-assembled module per representation shape, validated and run on
plain node (no flag), plain `wasmtime run`, and wasmtime under the proposal
flags (`-W function-references=y`, plus `-W gc=y` for the GC shape):

| shape | node 26.15.0 default | wasmtime 40.0.0 default | `-W function-references` | func + gc |
| --- | --- | --- | --- | --- |
| i32 slot + `call_indirect` (rho's shipped shape) | runs | runs | runs | runs |
| reference types alone (`ref.null func`, `ref.func`, `table.set`/`get`, declarative elem) | runs | **runs** | runs | runs |
| `(ref null $sig)` table + `table.get` + `call_ref` | **runs natively** | **refused** | runs | runs |
| bare `ref.func` + `call_ref`, table-free | **runs natively** | **refused** | runs | runs |
| funcref in a GC struct field + `struct.get` + `call_ref` | runs | refused | refused | runs |

Node's staged V8 flag (`--experimental-wasm-typed-funcref`) no longer
exists — typed function references ship in V8's wasm core, no opt-in. The
`--wasm-staging` build also takes every shape. wasmtime 40 keeps
function-references off by default; the plain invocation answers "failed to
parse WebAssembly module", and the ABI's native recipe pins that plain
invocation — `spec/internals/abi.md`: plain wasmtime, no linker flags, "this
is the contract, not a special case".

The middle row answers the staged plan's "null-or-func representation
without typed refs" question by experiment: the reference-types proposal IS
on by default in both engines — `ref.func`, `ref.null func`, funcref
locals, table.get/table.set, declarative element segments all run — but
none of it can CALL a funcref value. The only shipped dispatch on a funcref
is `call_indirect`, which consumes an i32 table index, so a table-free
`(ref func)` fn value has no call path until `call_ref` (typed function
references) arrives. The reftypes probe module demonstrates exactly that:
every reference-types instruction runs, and the dispatch still goes through
the table slot.

## Why the typed-refs representation stays staged

Two independent reasons, both measured:

1. **The default build must run on plain wasmtime 40**, which refuses
   `call_ref` and `(ref null $sig)` tables. A fn-value representation
   riding typed references cannot ship in the default emitter; it would be
   a feature tier (`features.ts` records the name, hosts probe and refuse
   by name) that V8-only hosts could spell.
2. **The tier's measured value on V8 does not carry it.** The prior lane's
   byte-level rewrite of real compiled modules into the typed-table flavor
   (`lab/notes/typed-funcrefs.md`) measured ARG +11% (the extra
   `table.get` bounds check costs what the removed signature check saved),
   SORT ×0.729 (an engine-optimizer effect the mechanism cannot promise),
   and a dispatch-isolated microbench of A `call_indirect` 0.761 ns vs
   B `table.get`+`call_ref` 0.786 ns vs C static `ref.func`+`call_ref`
   0.358 ns. The typed-table intermediate is worth nothing or negative on
   today's engines; the bare-funcref shape (rung two) is worth exactly the
   0.4 ns/call dispatch residual, and it needs the GC struct shape for
   capturing closures, which wasmtime refuses even under the
   function-references flag alone.

Re-land rung two when plain `wasmtime run` takes the GC-struct shape (the
probe above is the watch: `gc_struct` flips to accepted-by-default). Until
then the honest ceiling stays recorded: C − A = 0.40 ns/dispatch on V8.

## What landed instead: the static immortal closure pool

The non-capturing half of the lever does not need ANY proposal. A
non-capturing closure's 16-byte heap object carries no per-instance state —
the header is inert (a fn value cannot be compared, hashed, shown,
serialized or held weakly; the checker refuses every identity read), the
capture layout is the shared empty one, and the only live word is the
funcref-table slot at +12. So `[build].static-closures = true` folds every
non-capturing creation to one `i32.const`: the address of an immortal pool
block below the heap start, the string-literal pool's law exactly
(`IMMORTAL_RC` strong word at +0, zero weak word, capture-layout tag,
remapped slot at +12; one block per distinct tag-and-slot pair; the
deterministic kept-function order). The RC twins range-check a pointer
below `heapStart` out before touching a header (`emitNotHeapObject`), so
dup, drop and the weak twins do no memory work on the value; the allocator
never handed the address out; `__rho_live_objects` never counts it; the
allocation counters and the alloc-log see nothing.

Everything else is untouched by construction: the IR keeps its
`allocClosure` instruction (reachability, table compaction, the RC balance
verifier, devirtualization — all read the same instructions), the indirect
call still loads the slot from env+12, capturing closures and trait-object
boxes keep today's heap objects (their captures and vtable payloads are
real state), and the off build emits not one byte differently (the fold
branches on the option in the instruction emitter alone; the pool
reservation only exists on an on build). The threads tier composes: the
pool reserves after the shared region, before the bump heap.

The implementation surface: `packages/compiler/src/wasm/emit/closurepool.ts`
(the reservation and assignment walks, one module so `module.ts` keeps
under the split-layout ceiling), the `allocClosure` fold in `fe-instr.ts`,
the option in `options.ts`, the pool segment in `module.ts`'s data
section, and the `static-closures` build key through the manifest/CLI
(exactly the `cycle-collector` path). Spec: `spec/internals/memory.md`
gains the pool's law beside escape promotion, the other allocation-elision
lever.

## What it measured

`lab/results/static-closures-ab.json` (min-of-25 interleaved rounds over
four legs — lane off/on and master-era off/on, so the off columns are the
era-neutral yardstick and the on columns isolate the fold; 8-round churn
guards green; the two eras' off builds byte-identical per kernel):

| kernel | allocations off → on | wall off → on | era-on (no lever) |
| --- | --- | --- | --- |
| ARG — 2M creations+calls through a non-inlinable barrier | 2,000,000 → **0** | 19.613 ms → **5.564 ms** (**×0.284**) | 19.959 ms |
| LOOP — closure in a local, dispatch devirtualized | 1 → 0 | 2.648 ms → 2.635 ms (×0.995) | 2.634 ms |
| SORT — comparator per sort call, n·log₂n indirect calls | 19 → 13 | 18.136 ms → 18.060 ms (×0.996) | 17.851 ms |

Reading it honestly: ARG is the prize — a fresh closure per iteration
paid an allocator round trip (header init, size-class pop, payload zero,
and at death the release, the free-list push) on top of every call, and
the fold removes it whole, 3.5× on the whole-process wall. SORT and LOOP
are dispatch-dominated shapes whose creations were never the bottleneck;
the lever does not touch the indirect dispatch (that residual is rung
two's, priced above). The compiler tests pin the same law exactly:
`packages/compiler/test/static-closures.test.ts` asserts the law kernel's
56 → 4 counters (the delta IS the 52 non-capturing creations), the
byte-identity edges (a program with no pool site — capturing only, dyn box
only, method value only — builds byte-identically on and off), the map
composite-key path over a static eq closure, and the threads composition.

## The refusal edges

Pinned in the tests, each with its reason: a capturing closure's capture is
state and keeps its heap object; a method value's receiver is state; a
trait-object box's payload and vtable base are state; the runtime's
composite-key eq closures (`cfnref$`, the consumed-env family) may ride the
pool because the runtime's dup/drop per probe range-checks out — proven by
the map test running the runtime path leak-free.

## What the follow-up inherits

- The pool changes the OBJECT, not the convention: when rung two lands, its
  capturing-closure shape (GC struct with a `(ref null $sig)` field)
  replaces the 16-byte object wholesale; the pool's per-pair dedupe and the
  deterministic order are the shape the bare-funcref table of non-capturing
  sites would keep.
- The probe script (`lab/funcref-probe.mjs`) is the watch for the staging
  decision: re-run it per wasmtime upgrade; the rung-two gate is the
  `gc_struct` row's default column.
- The tagged-i32 alternative (fn words as tagged table indices, no engine
  feature at all) remains unexplored by choice: it buys the same
  allocation elision but a branch on every fn dup/drop and a rewrite of the
  RC balance law's "heap slot holds a pointer" invariant — the pool gets
  the allocation prize without touching the verifier.
