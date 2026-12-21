# Escape analysis and RC traffic: the borrow-sandwich prototype, and the stack-allocation design

Item 20's Allocation-and-RC lever, prototype phase: "paired increment/decrement
elision and a local-value (borrow) analysis; escape analysis that
stack-allocates non-escaping structs, tuples and enums". This note carries the
survey of where the RC traffic is today, the landed prototype (the
borrow-sandwich pass, `packages/compiler/src/rcborrow.ts`), its measured
kernels (`lab/results/escape-proto.json`), and the design for the stack
allocation half — which is NOT built here; it names the exact emitter hooks
the follow-up lane implements.

## Survey: how allocations are refcounted today, and which pairs are already folded

Every heap allocation (`allocStruct`, boxed `allocEnum`, `allocClosure`,
`allocDyn`, `concatN`, static strings) enters `insertRc` at strong count 1 and
is owned by exactly one slot. The traffic is `dup` (a `rho_dup` call — one
header RMW) and `drop` (a `rho_drop` call — decrement, disposal walk when it
hits 0). Both are real wasm calls per operation.

The existing machinery already folds four shapes (all in rc.ts, pre-existing
on master):

| Shape | Mechanism | What it saves |
|---|---|---|
| a collection/string receiver read feeding its runtime call | `findBorrowTarget` + the `_b` borrowed variants (`BORROW_RECEIVER`, ~60 names) | dup + callee drop per receiver read |
| the two-operand string compare | `tryBorrowArgs` → `rho_str_eq_borrow` | four RC ops per comparison |
| a dying local's last read feeding a consuming call | `tryMoveLastUse` (the last-use move) | dup + frame-end drop per transfer |
| a dead container temp read through | the `isDeadTempContainer` rule | the container's dup/drop lifetime, moved earlier |

`coalesceTempLocals` folds none of the RC traffic — it is non-heap by
construction (its law states heap traffic untouched), so the pairs below are
NOT already folded by it.

What remained after all of the above (measured on master's compiler, loop-
weighted census — `scratch/rc-weighted2.mjs` methodology): `dup; ...;
drop t` sandwiches around BORROW-ONLY uses of the dup'd temp:

- scalar field reads: `dup t19 <- t3; loadField t18 <- t19+12; drop t19`
  (struct-churn's loop: one pair per field read, per iteration);
- `storeField` container bases: `dup t28 <- t23; ...reads...;
  storeField t28+16 <- t29; drop t28` (the 18-particles get/mutate/set
  dance: three dups + three drops per `s[i].a = s[i].a + s[i].b`, six per
  iteration across two statements, on 100k iterations);
- the same two shapes feeding borrowed runtime calls' receivers and any
  argument position of a `borrowArgs` call.

These are pure paired increments/decrements: the dup's ref is released by the
window's own drop, nothing consumes it, and the source local keeps its
reference throughout. (Tuples, for the record, are already free: the group
shapes are non-heap value structs — `groupInit`/`groupGet`/`groupSet` carry
zero-heap law in rc.ts — so "stack-allocating tuples" is already the emitted
reality for scalar tuples; the lever's remaining substance is structs and
boxed enums.)

## The landed prototype: the borrow-sandwich pass

`elideBorrowSandwiches` (rcborrow.ts, wired between `coalesceTempLocals` and
`verifyRcBalance`): per flat instruction list, find `dup t, x ... drop t`
windows where `t` is only ever mentioned in borrow positions (field/payload/
tag/dropField bases, `storeField` bases, `borrowRecv` receivers, `borrowArgs`
arguments), `x` is never written or consumed inside the window (a consumed
slot is emitter-zeroed — the window's reads would see null), and no control
instruction sits between (expression evaluation lowers contiguously, so the
real windows are straight-line). The rewrite points the borrow reads at `x`
and deletes the pair. Nested windows (a storeField base spanning inner read
sandwiches) rewrite outer-first; every rewrite shrinks the list, so the
continued scan terminates.

Soundness: the object's strong count never rises during the window and never
reaches 0 (the source holds its reference throughout — the law enforces no
consume/write of `x`), so even weak-timing modules (`weak_upgrade` reads the
strong count) observe identical answers; the last-use move's "the object dies
inside the callee" hazard has no analogue here. The balance verifier
re-checks the module after the pass, and its output is ordinary post-insert
IR — no new verifier rule.

Measured final-IR traffic (whole module, dup/drop counts without → with;
`lab/results/escape-proto.json` carries the full record):

| Program | dup | drop |
|---|---|---|
| 18-particles-struct-100k | 10 → 0 | 13 → 3 |
| struct-churn | 4 → 0 | 8 → 4 |
| 21-fieldpath-view-rows-100k | 7 → 0 | 8 → 1 |
| 40-image-pipeline | 1057 → 486 | 1805 → 1234 |
| 48-compress | 557 → 389 | 944 → 776 |
| json | 514 → 452 | 1087 → 1025 |
| 17-churn-mixed-200k | 2 → 2 | 4 → 4 |

17-churn-mixed is unchanged by design: its loop dups feed consuming
`rho_str_concat` calls — real transfers, not sandwiches. dupReg counts are
untouched everywhere: a heap field COPY out of a surviving container is a
real copy (moving it out would need the dying-container move, below).

Wall A/B (10 parallel lanes on the machine; legs interleaved per round with
rebuilds between, so both sides sample the same load; min-of-9 per leg,
min-of-mins across 5 rounds; sizes dialed up so RC work is a visible fraction
of the wall):

| Kernel | with | without | delta |
|---|---|---|---|
| particles@2M (get/mutate/set loop) | 32.3 ms | 64.4 ms | **−49.8%** — ~2x in every round |
| json@8MiB (parse + walk) | 213.8 ms | 215.8 ms | −0.9% (noise floor) |
| struct-churn@2M (allocate-then-read) | 18.6 ms | 17.0 ms | **+9.3%** — see below |

The struct-churn regression is real, stable across 7 dedicated process pairs
and both engines (Liftoff +14%, TurboFan +37%), and it is NOT a property of
the IR — the elided loop is strictly shorter and does strictly less. Three
discriminating experiments on the elided module pin it to the removed CALLS
themselves, not to alignment, header traffic, or local shape: +2/+4 nop bytes
before the loop change nothing (18.88/18.90/19.02 ms); re-adding only
rho_dup's header RMW inline (no call) changes nothing (18.88 ms); re-routing
the loaded value through a temp slot + zeroing without calls changes nothing
(18.65 ms). The loop's critical path is alloc-call → field stores → drop-old
call → field load of the just-written block (LIFO reuse hands back the same
address every iteration); the removed dup/drop calls were independent work
that overlapped that path's latency bubbles, and the tightened loop now pays
them exposed. This is one engine's scheduling luck on one shape — an IR-level
rule that skipped the shape would be chasing codegen luck, so the pass stays
engine-blind and the record carries the finding. The shape's real fix is the
stack-allocation design below, which removes the alloc/drop cycle itself.

Compile speed: `manyInstances(8000)` (~24k instances) interleaved A/B three
times — within the ±3% noise band (1418–1483 vs 1393–1520 ms); the per-
function window scan is not visible at that scale.

Gates at the time of writing: compiler suite 4692 pass / 0 fail (10 new
rcborrow pins), full-suite and claimcheck numbers in the commit message;
claimcheck unfiltered GREEN=802 RED=0 with every `__rho_live_objects` leak
probe at 0.

## What the prototype does NOT take (the remaining traffic)

1. **Dups feeding consuming calls** (17-churn-mixed): the copy is the
   semantics (the callee takes a reference it will release). The lever table's
   "local-value (borrow) analysis" would generalize the mut-method receiver
   law to read-only USER function parameters: a cross-function fixpoint marks
   a heap param borrowed when the callee never transfers it (never stores it,
   never returns the slot itself — the lowerer routes every use through a
   dup, so `return p` and `storeField ... = p` off a borrowed param are
   already sound as reads), every consuming arg position it appears in is
   itself borrowed, it is never written on a merge path (borrowed merging
   with owned reads "maybe" and the frame-end drop would free the caller's
   object), and `callIndirect` args always refuse. The IR machinery already
   exists end to end: `param.borrowedRecv` skips the callee's frame-end drop
   and the verifier balances it; `borrowArgs: true` call sites skip the
   consumption and the emitter's slot zeroing. The work is the analysis and
   the call-site/param rewrite pre-rc-insert, AFTER tailrec (whose bail
   reads `borrowedRecv`) — no emitter change. Follow-up lane material.
2. **dupReg field copies out of surviving containers** (20-option-struct):
   moving a payload out needs the dying-container move — the drop walk must
   skip a nulled field — an emitter/runtime-adjacent change, refused here.
3. **The allocate-then-read shape** (struct-churn): the dup/drop pair is
   gone but the alloc/drop cycle (rho_alloc + the old object's rho_drop per
   iteration) remains — that is the stack-allocation design's target.

## Design: stack allocation for non-escaping structs and enums

(The design below was named but NOT built by that prototype lane. The lane
that landed this half chose a narrower route — scalar replacement into frame
slots, `packages/compiler/src/escape.ts`, no shadow stack and no emitter
change — and its story, measurement and widening path live in
`lab/notes/escape.md`. The shadow-stack hooks below remain the route for
shapes that need a real address to exist.)

The qualification analysis is IR-level (the lane this note belongs to owns
it); the emission needs hooks in `wasm/emit.ts` and the runtime bodies —
named here, not implemented (the emitter split is in flight on another lane).

### What qualifies (the escape analysis, conservative cut)

An allocation site qualifies for the shadow stack when, within its function:

1. **No ownership transfer out**. The allocation's temp reaches only:
   - a `storeLocal`/`declareLocal` of a slot whose every death is a `drop`
     inside the same function (the scope-end drop, a reassignment drop, or
     the break/continue drop walk — all already emitted);
   - borrow positions (field/tag reads, `storeField` bases, borrowed call
     positions) — reads are free;
   - a consuming call argument ONLY when the call is the object's `drop`
     itself (the last-use move into a call transfers ownership to a callee —
     escape). Inlined callees do not exist at this stage's call sites (the
     inliner has already merged them), so no call is trusted.
2. **No container write**: never a `storeField` src into a heap field of
   another object, never an `allocClosure` capture, `allocDyn` payload,
   `concatN` string piece, never an argument of `rho_array_push` /
   `rho_map_set` / any collection helper (those ARE container writes).
3. **No return**, no `callIndirect` argument, never a `rho_weak_new` /
   `rho_weak_upgrade` operand, never a `resultBorrowsArg` region owner
   (those ride extern calls, which are already borrowed and never
   qualified — but the law refuses anyway).
4. **The death drop dominates every exit that can observe the object**:
   the slot's drop is either at the same loop nesting as the alloc (per-
   iteration death) or in a scope the alloc's scope nests inside; break/
   continue paths' drop walks already run before the loop exits, so the
   shadow pointer pops in stack order — no interior pointer survives a pop.
5. **No `Drop` impl requirement change**: a qualified struct with a user
   `drop` keeps its call at the death site (the shadow stack changes where
   the bytes live, not when `drop` runs).

The analysis runs pre-rc-insert (it reads the lowerer's transfer shapes, the
same window the borrow-param analysis would read) and marks the qualified
`allocStruct`/`allocEnum` instructions with an IR flag, e.g.
`stack: { slot: number }` — every function gets a frame slot numbering for
its qualified allocations, max-live computed from the nesting (loop-local
allocations reuse one shadow cell per iteration; the per-frame worst case is
the max over program points of the summed sizes of simultaneously-live
qualified objects).

### The emitter hook (what wasm/emit.ts must add)

One wasm global and two inline sequences:

- `__rho_sptr: global i32` — the shadow stack pointer, initialized once in
  the module's start sequence to a region base chosen in the memory map
  (a reserved band between the drop-stack cells and the heap start; 64 KiB
  is the first size — the same order as the drop stack's worst case today).
- **Stack alloc (replaces the `call rho_alloc` at qualified sites):**
  `ptr = __rho_sptr; __rho_sptr += align8(size)` — two instructions inline
  (`global.get`, `global.set` plus the returned value), no header
  initialization (see below), and the allocation counter bump the debug
  instrumentation reads moves to the same site (the counters law: an
  allocation this function caused records at the site — stack allocations
  count too, or instrumented builds mis-report).
- **Frame save/restore:** the function prologue reads `__rho_sptr` into a
  dedicated wasm local; EVERY exit path (returns, the frame-end fallthrough,
  `brk`/`continue` drop walks' exits, `leaveBlock` region exits) restores
  it. This is the mechanical analogue of the RC inserter's drop walk — the
  emitter already enumerates every exit for the frame-end drops; the restore
  rides the same enumeration. Traps never return, so a trapping call leaves
  `__rho_sptr` stale only in a dead instance (the reentry probes run on
  live instances; `mem/reentry-reuse` stays the guard).
- **Region check:** at function entry, if the frame's max-live-bytes
  exceeds the region's remaining space, the whole frame falls back to the
  heap path (one branch per qualified function; both bodies emitted). Deep
  recursion of qualified frames then degrades to the heap — sound, slower,
  never trapping where the program didn't before.
- **Death drops:** a qualified slot's `drop` does NOT call `rho_drop`. With
  the header kept (see the layout law below) the emitted body is: the
  per-type child-disposal sequence for the object's heap-typed fields (the
  emitter already owns these bodies inside `rho_drop`'s tag walk — they
  factor out into per-type disposal snippets the walk inlines today), then
  nothing (the bytes die with the pointer restore). The RC header is NOT
  initialized and NOT decremented — no dup can ever reach a qualified
  object (the escape law refuses every transfer), so the counts would be
  dead words; the `__rho_live_objects` accounting does not count qualified
  allocations at all (they are not heap objects; the leak law stays
  "everything that was counted dies", and the alloc-counter accounting in
  instrumented builds counts them at their sites as allocations caused).
- **Layout law, first cut: keep the boxed layout identical** — header words
  present but dead, payload at the usual offsets. This keeps every field
  offset, every `loadField`/`storeField`, every group shape and every
  existing test honest; the win is the removed alloc/free cycle and the
  removed header traffic, not bytes. A second cut may pack the payload at
  +0 and save the 12 B header per object (the fine-band note's 24/32 B
  classes then shrink 12 B) — that variant needs a parallel set of field
  offsets per type and is explicitly follow-up work, not part of the first
  landing.

### What the follow-up lane implements, in order

1. The qualification pass (IR, pre-rc-insert, post-inliner) + the balance
   verifier's rule for qualified slots (a qualified `drop` is a no-op
   release the verifier accepts like a consumed slot).
2. The emitter hooks above (the split emitter's `wasm/emit.ts`): the
   `__rho_sptr` global, the alloc/restore sequences, the per-type disposal
   snippets factored out of `rho_drop`'s walk, the counters coupling.
3. The memory-map entry for the shadow region (the ir.ts map documents the
   reserved band; the drop-stack cells stay where the fine-band note put
   them), plus the reentry law: `mem/reentry-reuse` must stay green, and a
   new claimcheck probe pins the law "a qualified object's address never
   reaches a free-list push" (a white-box walk like
   `mem/string-cap-word-law`'s, asserting no shadow-region pointer is ever
   listed) and a deep-recursion probe pins the fallback (1000-deep
   qualified frames still answer correctly with the region exhausted).
4. The measured targets: struct-churn@2M is the standing benchmark (the
   prototype's honest regression — the alloc/drop cycle is its cost now),
   plus the mem probes' footprint channel (`live-struct3-50k` etc., page
   deltas, load-independent) and the compilerspeed gate (compile time must
   stay inside the scaling pins).

### Interaction with the borrow-sandwich pass

Stack allocation makes the sandwich pass LESS critical for qualified shapes
(no RC header traffic to elide) but the pass keeps its value everywhere
else: container-sourced reads (the particles dance — array elements are
heap objects the shadow stack never owns), borrowed call arguments, and all
the shapes the escape analysis refuses. The two passes compose: the
qualifier reads the same transfer shapes and may reuse the sandwich pass's
borrow-position enumeration.
