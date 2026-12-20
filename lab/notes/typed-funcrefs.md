# Typed function references: the probe, the representation wall, the measured ceiling

Item 20's emitter lever — function references as typed `(functionref $sig)`
values instead of integer table slots — is the staged follow-up of the
borrowed-env landing (`lab/notes/noncapturing-closures.md`): the SORT and ARG
residuals there (1.5 and 0.4 ns/call) are the indirect dispatch itself, the
env+12 slot load plus the signature-checked `call_indirect` standing in front
of a body the engine can no longer see through. This lane probed the lever on
the repo's two engines and measured what it would do to those two kernels,
without touching the compiler: it rewrites the real compiled modules at the
byte level into the flavor the emitter would produce under a
function-references target. The verdict is a measured staged finding, not an
emitter change — the probes name the reason, the numbers name the size.

Records: `lab/results/funcref-node.json` (V8 leg, kernel A/B, dispatch
microbench) and `lab/results/funcref-wasmtime.json` (the refusal probe; the
flagged A/B). Harness: `lab/funcref-ab.mjs` (`pnpm build && node
lab/funcref-ab.mjs`).

## The probe verdicts (the reason)

| shape | Node 26.15.0 / V8 | wasmtime 40.0.0 default | wasmtime flagged |
| --- | --- | --- | --- |
| typed table `(ref null $sig)` + `table.get` + `call_ref` | native | **refused** | `-W function-references=y` accepts |
| bare `ref.func` + `call_ref` | native | refused | the flag accepts |
| funcref in a GC-struct field (`struct.get` + `call_ref`) | native | refused | needs the flag **plus** `-W gc=y` |

Wasmtime 40's default feature set turns function-references off (the plain
invocation answers `function references support is not enabled` / `tables
with expression initializers require the function-references proposal`);
the flag exists and the flagged engine runs every shape, but the ABI's
native recipe pins the plain invocation — `spec/internals/abi.md`: "Plain
wasmtime — `wasmtime run module.wasm`, no linker flags: … this is the
contract, not a special case." A build whose code carries `call_ref` is not
a valid rho artifact for that contract, and the default build must run on
both engines. So the lever cannot land in the default emitter today; what
follows is what it would buy, so the staging decision is made by numbers.

V8 needs nothing: typed function references are part of its shipped wasm
core — the flavor, the bare-funcref shape and the GC-struct shape all
instantiate natively (recorded in `funcref-node.json`'s engine probes, the
GC-struct probe answers 41 through `struct.get` + `call_ref`).

## The representation wall (why the flavor is a table.get, not a bare ref)

A rho fn value is a 16-byte heap object in LINEAR memory (strong/weak RC,
capture-layout tag, the hoisted body's funcref-table slot as an i32 at +12,
captures packed from +16). A funcref is an engine reference — it cannot live
in linear memory, and the only bridge from the i32 slot word to a funcref is
a table. So on top of today's object representation, the typed-funcrefs
flavor is exactly:

- one table of `(ref null $sig)` per distinct interned call_indirect
  signature, with the same slot layout as table 0 (foreign-signature slots
  hold `ref.null $sig` — a site never loads one, the runtime check it
  replaces guaranteed that);
- every `call_indirect $sig 0` site becomes `table.get $tN` + `call_ref
  $sig` (identical stack shape: the slot i32 on top becomes the typed ref).

The runtime signature check disappears (the table's element type IS the
proof); the table indirection and its bounds check stay. Everything else —
the object, the RC law, `borrowRecv`/the callee-temp contract, the ABI's
exports and table 0 — is untouched; `allocClosure` stays, so this flavor
does NOT deliver the non-capturing-closures follow-up's "the object goes
away" design point. That point is rung two.

The harness realizes this flavor by rewriting the emitted bytes (a walker
over scan.ts's body vocabulary, a per-signature typed table + typed element
segment per signature, `0x11 <t> 00` → `0x25 <n>` + `0x14 <t>`), asserts
`WebAssembly.validate`, asserts the IR census's callIndirect count equals
the byte-walk's site count, and asserts per run that both flavors answer the
identical checksum with `__rho_live_objects() == 0`. The trap classes match
(call_indirect's out-of-bounds/type-mismatch become table.get's
out-of-bounds/call_ref's null — unreachable from type-safe rho programs).

## What it measured (min-of-25 interleaved rounds, churn guards green)

Kernels: the survey's SORT (200k i64 elements, ~3.5M comparator calls
through a non-inlined merge sort) and ARG (10M calls through a
non-inlinable barrier) — the two shapes that carry the residual. The two
flavors alternate inside every round; only within-record ratios are claims
(the run's loadavg 12.4 → 11.5, parallel agent lanes on the machine).

On V8 (the precise, in-process leg):

| kernel | call_indirect | call_ref flavor | ratio |
| --- | --- | --- | --- |
| SORT | 34.057 ms | 24.821 ms | ×0.729 (−2.62 ns/call) |
| ARG | 9.170 ms | 10.259 ms | ×1.119 (+0.11 ns/call) |

The dispatch microbench (100M dispatches through four identical one-argument
callees; the slot word rides a mutable global re-stored and re-read every
iteration — the obj+12 analogue the engine cannot fold):

| shape | ns/dispatch |
| --- | --- |
| A `call_indirect` (today) | 0.761 |
| B `table.get` + `call_ref` (the flavor) | 0.786 |
| C static `ref.func` + `call_ref` (the rung-two shape) | 0.358 |

Reading the numbers honestly:

- **The dispatch itself does not get cheaper.** B ≈ A (+3%) at the raw
  dispatch: V8's call_indirect signature check is already inline-cached away
  at monomorphic sites, and the flavor's extra `table.get` bounds check
  costs what the removed compare saved. ARG's +11% is that effect plus the
  call-site shape (the barrier's callee flows through a parameter; the
  object escapes, so nothing folds).
- **SORT's −2.62 ns/call is bigger than the survey's whole dispatch
  residual (1.5 ns/call)** — so it is not the signature check's cost. It is
  the engine optimizing THROUGH the differently-shaped dispatch (most
  plausibly inlining the comparator body the call_indirect inline cache
  kept opaque at that shape). Real on this kernel, but an engine-optimizer
  effect that the mechanism cannot promise and that ARG immediately
  refutes; a compiler cannot book it as a dispatch-cost lever.
- **Rung two's ceiling is exactly the residual.** C − A = 0.40 ns/dispatch
  — the survey's ARG residual was 0.4 ns/call. The bare-funcref
  representation (fn values as engine references the engine can fold and
  inline through) is worth precisely the measured residual; the typed-table
  intermediate is worth nothing or negative on today's engines.
- **Under the flag, wasmtime runs the flavor ~4-6% faster whole-process**
  (SORT ×0.939, ARG ×0.951 — spawn-inclusive walls, min-of-15 interleaved).
  A real preference, but only reachable behind `-W function-references=y`,
  which the plain-wasmtime contract forbids for rho artifacts.

## The staged design

**Rung 1 — the typed-table flavor: do not land on today's numbers.** The
implementation would ride the existing feature-tier law
(`packages/compiler/src/features.ts`: reserved tiers recorded in the
`rho_abi` section, one `WebAssembly.validate` probe module per tier, hosts
refuse by name — the same shape an E0213 gate takes; `funcrefs` would join
the reserved list with a probe module shaped like the microbench B module):

- `typetable.ts` and `reach.ts` are unchanged (the indirect signatures are
  already interned before the type section serializes).
- `module.ts`: the table section carries table 0 plus one `(ref null $sig)`
  entry per interned indirect signature (reftype `0x63` + the s33 heaptype,
  min-only limits, same slot count); the element section appends one typed
  segment per new table (flag `0x06`, `ref.func` entries for same-type
  slots, `ref.null $sig` elsewhere; ref.func needs no declaration inside
  element segments).
- `fe-instr.ts`'s `callIndirect` case emits `table.get $tN` + `call_ref
  $sig` (`0x25` + `0x14`) when the build spells the tier; the trace-entry
  emission and `zeroIfHeap` callee handling are unchanged (the callee is a
  borrowed temp — the flavor consumes nothing new).
- `scan.ts`'s walker vocabulary grows `table.get` (u32 immediate) and
  `call_ref` (u32 immediate) — both currently in its NEVER-WRITTEN throw
  set — and the stack scan weights a reference as one 8-byte-unit slot.
- The ABI surface does not move: table 0 stays the funcref table the
  record-driven hook dispatch and any future link story use; exports are
  untouched; the `rho_abi` section records the tier name.

The probe verdicts above are why it stays reserved: the default build must
run on plain wasmtime 40, and it would stay call_indirect there — the tier
would exist so V8-only hosts could opt in to a flavor whose measured value
on V8 is ARG-negative and SORT-optimizer-shaped. The numbers do not carry
an opt-in tier.

**Rung 2 — the bare-funcref representation: the real follow-up.** The
survey's "the object goes away for non-capturing closures" point needs fn
values that are not linear-memory objects: a non-capturing fn value becomes
the `(ref $sig)` funcref itself (dup/drop become no-ops — `ref.func`
results are engine-immortal, so the RC machinery evaporates at those
sites); a capturing closure becomes a wasm GC struct whose funcref field
rides beside the capture words (`(ref null $sig)` fields are legal — the
struct probe answers on V8 and, under both flags, on wasmtime 40). That is
a value-representation change with engine GC mixed into one value kind —
the emitter's locals/places law, the dup/drop sentinels and the capture
layout all move — and it is worth running only when the engines take it
under DEFAULT flags: re-probe the struct shape on plain `wasmtime run`
(the v40 verdict here is refuse), and land it as its own tier when the
answer flips. The microbench's C row is the target's measured ceiling:
0.358 vs 0.761 ns/dispatch on V8 — the 0.4 ns/call the survey measured as
ARG's residual, recovered exactly, before any inlining the engine adds on
top.
