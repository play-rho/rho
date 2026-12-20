# Non-capturing closures: the borrowed-env calling convention

Item 20's codegen lever, measured and landed on the lowering side alone (no
`wasm/` change). Records: `lab/results/nocap-before.json` (pre-lever) and
`lab/results/nocap-after.json` (post-lever), both written by
`lab/nocap-survey.mjs` (compile a kernel pair through the real pipeline, run
in Node, assert identical checksums and `__rho_live_objects() == 0` per run,
assert the census shapes, then time).

## The survey's three answers

1. **How is a closure value represented?** A fn value is a 16-byte heap
   object: strong/weak RC, capture-layout type tag, the hoisted body's
   funcref-table slot at +12 (`CLOSURE_SLOT_OFFSET`), captures packed from
   +16. Every closure expression site hoists `closure$N(env, params...)`
   and claims one table slot; a bare top-level fn reference allocates the
   same zero-capture object wrapping a `fnref$` thunk; method values
   (`mval$`) and variant ctors (`ctor$`) likewise.
2. **Does a non-capturing closure allocate an environment struct today?**
   YES — `lowerClosureCreation` emits `allocClosure` unconditionally, so a
   non-capturing site allocates `closureLayout([])`: the 16-byte header with
   zero captures, once per creation (`hoistInvariantAccess` refuses
   allocation-shape instructions, so a creation inside a loop allocates per
   iteration). The survey's kernels each show exactly one `allocClosure` for
   one creation, and their non-capturing hoisted bodies read `$env` zero
   times. Killing the allocation needs a static-immortal-object or typed
   funcref representation — emitter work (the follow-up lane), not
   lowering.
3. **What does one call through a non-capturing closure cost vs a plain
   call?** Under the old consumed-env law, two RC operations per call on an
   object that carries no state (the caller's dup into the call + the
   hoisted body's frame-end release of `$env`), on top of the dispatch
   itself. The post-inline devirtualizer already erases the indirect
   dispatch wherever the callee identity is provable (including loop-stable
   sites and inlined callers — `devirt/post-inline-inlined-caller` rides
   green), so the surviving tax was the churn, not the dispatch.

## The lever: the borrowed-env calling convention

A closure object is stateless from the caller's side of a call: the call
neither reads nor writes the object's fields (capturing bodies read
captures, but a `loadField` with a fresh reference costs a dup that belongs
to the body's own law, not to the call). So the object's reference handed
to a call need not transfer ownership at all:

- every hoisted body's `$env` parameter is **borrowed** (`borrowedRecv`,
  the mut-method receiver law): the callee never releases it;
- every fn-value call passes the callee object as a **read**:
  `callIndirect.borrowRecv` (the new field) or `call.borrowRecv` on the
  devirtualized sites, with the callee temp produced by a borrowed load
  (`loadLocal.borrow` / `loadField.borrowed` — rc-insert records the temp
  "borrowed", so no drop is expected of it and the emitter's callee-slot
  zeroing at the indirect call is harmless);
- the object's lifetime is governed purely by the fn value's own
  references — exactly like every other heap value. One `allocClosure`, the
  owner's one frame-end drop, zero RC operations per call.

Why a borrowed temp is mandatory on every indirect call: the emitter zeroes
an indirect call's callee slot when it takes the operand (the consumed
law's move, spelled before the argument reads), so an owned temp named as
the callee would have its word destroyed before rc-insert's frame-end drop
of it ran — the drop would hit zero and the object would leak. Hence
`evalBorrowedFnCallee` always lands in a "borrowed"-state temp: a plain
local costs one borrowed load; a place (`h.cmp`, boxed cells, boxed
captures) rides the mut-receiver borrowed hops; anything else evaluates
into an owned temp — whose frame-end drop stays the object's one release —
and the call borrows off it through one more borrowed read.

**The runtime's callbacks keep the consumed law.** The composite-key map
probes (`rho_map_set_c`/`get_c`/`has_c`/`remove_c`) dup the eq closure and
both key copies per probe and rely on the callee's frame-end releases. The
eq objects therefore name a separate `cfnref$` thunk family
(`fnRefSlotConsumed`/`emitFnRefAllocConsumed`) whose env parameter is the
old owned shape. These objects go straight from the staging temp into the
runtime call and can never reach a rho-side dispatch, so the two
conventions never mix. (The disposal walk's `hook(x)` sites are struct
dropFuncs — plain functions through `lowerFunction`, untouched.)

rc-insert skips consuming a `borrowRecv` call's callee; the balance
verifier requires a live reference instead; the last-use move scan already
vetoed borrowed position 0; the inliner already refuses `borrowRecv` call
sites (`siteEligible`), so a devirtualized direct call stays a real call
with zero RC ops rather than inlining with a consumed param copy.

## The A/B deltas (min-of-25 interleaved rounds after 3 warm-ups, rounds
26-33 the churn guard — every column's guard passed in both records; A and
B alternate inside every round, so the ratios are same-load comparable;
the machine carried heavy parallel load the whole time — before-record
load_1m 104, after-record 86 — so the absolute walls are labeled loaded
and only the within-record ratios are claims)

| kernel | before (ratio, tax) | after (ratio, tax) |
| --- | --- | --- |
| SORT — comparator through a non-inlined merge sort, n·log₂n calls (200k i64 elements) | ×1.63, 5.1 ns/call | ×1.19, 1.5 ns/call |
| LOOP — closure in a local, tight loop, 10M calls (dispatch devirtualized + inlined away before the lever) | ×3.53, 1.3 ns/call | ×1.16, 0.1 ns/call |
| ARG — closure through a non-inlinable barrier, 10M calls (identity unprovable, indirect) | ×9.83, 4.5 ns/call | ×1.90, 0.4 ns/call |

Reading the residuals: LOOP's whole gap was the churn (the dispatch was
already a direct call), and it is gone. SORT's and ARG's remaining ~0.4-1.5
ns/call is the indirect dispatch itself — the env+12 slot load plus the
signature-checked `call_indirect` standing in front of a body the engine
can no longer see through. That residual is exactly what item 20's
funcrefs/typed-function-references emitter lane removes; the lowering alone
cannot (a fn value's dynamic target is genuinely unknown at those sites —
the ABI has one table and one object shape).

## What the follow-up emitter lane inherits

- The representation law above holds verbatim; what changes with typed
  funcrefs is the OBJECT, not the convention: a non-capturing closure value
  becomes a bare funcref (or a static immortal object the dup/drop sentinels
  ignore), `allocClosure` disappears from non-capturing sites, and the
  borrowed-env read reduces to passing the ref itself.
- The emitter's `zeroIfHeap` callee handling at `callIndirect` assumes the
  consumed law for the callee slot; `borrowRecv` on the instruction is the
  lowering's contract that the callee temp is a borrowed view whose zeroing
  is inert. A typed-funcref emitter can keep the field (it drives rc-insert)
  and drop the zeroing.
- `devirt.ts`'s rewrite forwards `borrowRecv` from the indirect site to the
  direct call, so post-inline devirtualization keeps the convention without
  re-deriving it.
- The IR census in each record names what the emitter lane would erase:
  `allocClosure` at every non-capturing creation (one per kernel here), the
  surviving `callIndirect` at unprovable sites, and zero `$env` reads in
  non-capturing hoisted bodies.

## Gates this lever rode in green

`pnpm build` exit 0; `pnpm test` exit 0 (the whole fast suite, including
the RC pins, the devirt/inline suites, std and the examples' leak gates);
`node tools/claimcheck.mjs` unfiltered GREEN=802 RED=0. One byte-stream pin
moved with the law (`vsret-abi`'s indirect collect stream — its kernel's
`apply` now fits the inliner's budget because the lever removed its temps,
so the kernel grew padding statements to keep the function out-of-line and
the stream pinned).
