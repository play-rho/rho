# The optimizer's IR architecture

*Architecture decision record — accepted for 0.1.x. This page states the
decisions, not a survey: what the optimization IR is, what stays MIR, the
laws its passes may depend on, the migration order, and the evidence bar
each step must clear. The pipeline it governs the evolution of is
`spec/internals/pipeline.md`; the memory laws its ownership dialect
serves are `spec/internals/memory.md`.*

## The problem

The mid-level IR (MIR) is a structured slot IR: every value lives in an
IR local that mirrors a wasm local one-to-one, and control flow nests
(`if`, `while`, `switch`, `blockScope`) the way the wasm binary nests.
That shape is exactly right for half the pipeline — the lowering, the RC
insertion, the balance verifier, the wasm emitter and the ABI thunk
machinery all read it directly and stay on it — and exactly wrong for the
other half: global dataflow facts do not exist in a slot IR, so every
analysis-minded pass (constant propagation, bounds elision, hoisting,
strength reduction, unrolling, vectorization) re-derives the same facts
from scratch with per-pass local pattern matching over the lowerer's
spelling. Each pass re-walks the structured tree, re-chases write-once
copies to recover values, and re-states its own loop notion; the facts do
not compose, and a new pass must guess which earlier rewrite shaped its
input.

The standard substrate for the missing facts is SSA: def-use chains,
dominance and a loop tree that every classic pass consumes. Rewriting the
compiler onto SSA in one move before 0.1.0 would risk the working
pipeline, and 0.1.0 is precisely the point where the external contracts
freeze — so the optimizer's evolution has to be planned instead of
accidental. This record makes the plan binding.

## Decided by the owner (2026-12-28)

The owner decided the migration's class and shape on 2026-12-28: the
optimizer moves onto this record's substrate **whole** — one release,
every optimizing pass, each pass's legacy file deleted in the slice that
moves it — and the item carrying the move is **blocking**. The group's
rule classes an architecture defect whose deferral costs more later as
blocking, not optimization room, and the item is that defect by this
record's own evidence: the cures the move carries (callee summaries,
call-free regions, ranges, strides) are the substrate's natural
analyses, and written on the legacy shape-matching IR they are one more
recognizer each — another copy of "this function does not write this
parameter" beside the ones the borrow passes already carry, and another
spelling for the bounds proof to match.

The owner first classed the item included — work scheduled inside the
release, not ahead of it — then asked whether that state leaves passes
behind and whether the move can be done in one go. It can: the substrate
already builds every control shape the pipeline lowers (the loop tree
and the block arguments landed; no function declines for a loop), the
legacy surface the move replaces is seven files, and the half-migrated
state is the one the step-2 A/B measured as a cliff — two pipelines, each
new feature lowered twice, every pass proved twice. The earlier word is
recorded because it was given, and superseded by this one. The laws the
decision adds beside decision 4's order, and no dependent item re-opens
them:

1. **No slice flips a default.** The migration lands as one item whose
   gate is the last slice; until that gate is green, `legacy` stays the
   default and the byte-identity baseline exactly as decision 4 states,
   and `--opt none` never changes.
2. **A pass's legacy file is deleted in the slice that moves it.** The
   side-by-side state lives in the differential gate — both engines
   compile and run every corpus program — never in two live pass files:
   when a move lands, the legacy pass's work is subsumed, its file goes,
   and the pins that held its exactness move with it.
3. **The facts land once, and the moved passes read them.** Decision 3's
   declared analyses over the block-argument form — the callee
   summaries, the call-free regions, the alias facts, the ranges on the
   loop tree — stand behind one query interface; a pass's move replaces
   its per-shape rescans with the queries, never keeps both beside each
   other.

## Decision 1 — structured SSA with block arguments, region at a time

The optimization IR (OIR) is **structured SSA with explicit block
arguments**, built **per analyzable region or per function**, never as a
whole-module storage format.

- **Why not flat CFG+SSA?** A flat basic-block SSA with phi nodes is the
  best-known substrate, and the analyses (dominator trees, use-def, loop
  forests) it enables are exactly what this record wants. But rho's emit
  target is structured wasm, and a flat CFG loses the structure the
  emitter spells: re-materializing nested control from an arbitrary CFG
  (relooping) is a lossy, bug-prone step the pipeline would run on every
  compile for the rest of its life. The decision keeps rho's structured
  regions first-class: converting a region to blocks preserves the
  skeleton it came from, so legalization re-materializes the same
  nesting and only the dataflow inside it changes. Where a future pass
  genuinely needs flat-CFG freedom (trace scheduling, if-conversion
  beyond the existing unswitch), the skeleton law can be widened then —
  by amending this record, not by drift.
- **Why not sea-of-nodes?** Sea-of-nodes defers instruction order to a
  scheduler. rho's observable behavior is deterministic by charter: RC
  placement, trap order, allocation order and the float association
  order are all load-bearing, and a scheduler that reorders effects
  breaks them or needs effect chains heavy enough to erase the gain. The
  emit side is structured, not scheduled. The trade is wrong for this
  compiler.
- **Why not more MIR passes?** The status quo is the problem statement:
  slot-based local matching does not compose. Rejected.
- **Block arguments, not phis.** A join block's conflicting incoming
  values become the block's declared parameters, and each predecessor's
  terminator carries the values it hands over. Loop headers take block
  arguments for loop-carried values, which makes induction variables
  ordinary values with one def — the shape strength reduction and the
  vectorizer consume. Block arguments also legalize mechanically: a
  parameter is a fresh slot, each incoming edge stores its value into it,
  and no phi-to-slot resolution pass is needed.

Conversion bails to MIR wholesale and the pass stands down for that
function whenever the region carries a shape the conversion does not
model (an unsupported instruction kind, a slot read with no incoming
definition on some path, a control shape outside `if`/`while`/
`blockScope`/`break`/`continue`/`return`). A bail is the normal path for
a body the substrate does not yet model — the original MIR body compiles
unchanged, and widening the modeled surface is exactly the incremental
introduction plan below. No partial conversion ever reaches legalization.

## Decision 2 — MIR stays; OIR is a projection

MIR remains the module's storage format and the substrate of everything
that touches ownership or the wasm boundary: the lowering, tail-recursion
elimination, inlining, devirtualization, escape promotion, bulk fill/copy
and pre-sizing, RC insertion and the balance verifier, the borrow-elision
passes, the thunk injection and the emitter. None of them move onto OIR
in this plan; several of them are the reason MIR is shaped as it is.

OIR is derived on demand and consumed in place:

    MIR function/region --lower--> OIR blocks+values
      -> OIR passes (pure dataflow, loop tree, ranges, cost models)
    OIR --legalize--> structured MIR body
      -> the ordinary pipeline continues (later passes, RC, emit)

No module is ever *stored* in OIR; there is no OIR serializer; the
incremental machinery invalidates by function, and a function's OIR lives
no longer than its passes run. `lower` is structure-preserving (Decision
1) and `legalize` is its inverse plus the rewrites the passes made:
block parameters become fresh slots with one store per incoming edge,
values become their defining instructions or slot copies, and the
structured nesting re-materializes from the preserved skeleton. The
legalized body is ordinary MIR to everything downstream — rc-insert and
`verifyRcBalance` re-check it like any pass's output, and an OIR pass
that runs in the pre-insert window must emit only shapes rc-insert
already sees (the same law the loop rewrites carry today).

## Decision 3 — declared laws, not lowerer spelling

The reason OIR passes compose is that the facts they consume are declared
on the IR, not re-derived from what the lowerer happens to emit. The
dialect contract:

- **Ownership.** Every OIR value carries an ownership class: `owned` (a
  strong reference this code must release or hand over exactly once),
  `borrowed` (a view; readable freely, never released), or `scalar`
  (untracked). A `dup` or a `drop` is an explicit memory-effect
  operation that legalization re-emits verbatim; a pass may never
  duplicate a use of an `owned` value, never invent a release, and never
  move an effect across a release of an operand it reads. These are the
  MIR RC discipline restated on values; the balance verifier remains the
  mechanical gate that catches a violation after legalization.
- **Effects.** Every operation declares an effect class: `pure`
  (GVN-able, LICM-able under the trap and float laws), `readonly`
  (hoistable across unrelated writes, not CSE-able across a possible
  writer), `write` (memory-writing; ordered), `alloc` (a fresh object;
  CSE-able only by proof the two sites cannot both run), and `opaque`
  (an un-inlined call or an indirect call; a full barrier for every
  other effect). Passes consult the declaration, never a per-pass
  allowlist keyed on instruction kinds spelled by the lowerer.
- **Traps.** Operations that can trap (division and remainder by a
  possibly-zero operand, `MIN / -1`, the checked-arithmetic shapes of a
  debug build, bounds-refused accesses) declare it. A trapping pure
  operation may be commoned or hoisted only when the pass can prove the
  trap still occurs on exactly the paths it occurred on; the declared
  law is the constprop table's — trap-shaped divisions are never folded
  or moved past their guard.
- **Float and order.** Scalar floats answer the wasm scalar ops
  bit-for-bit: no reassociation across the written association order, no
  fold except by the constprop table (every operand and the result
  finite; each f32 operation computes on exact f32 operands — the
  constants the fold reads ARE the emitted f32 values — and rounds once,
  `Math.fround`, so a folded chain answers the unfolded run's bits and
  never computes in f64 with one rounding at the end; `-1.0 * 0.0` folds
  to `-0.0`; a NaN operand never folds
  through), no `fmin`/`fmax` operand swap (the NaN payload follows the
  written order). Integer arithmetic wraps; shift counts mask. These
  laws are already pinned in `constprop.test.ts` for the MIR pass; the
  OIR passes inherit them verbatim.
- **Bounds and ranges.** Range facts (an interval per integer value,
  length-relation facts such as `i < len(a)` derived from the dominating
  conditions) are produced by declared analyses and consumed by bounds
  elision and the vectorizer. No pass matches the lowerer's access
  spelling to recover a proof the range analysis can state directly.
- **Phases.** An OIR pass declares its phase: `pre-rc` (it may rewrite
  shapes rc-insert consumes; its outputs must be ordinary pre-insert
  MIR shapes) or `post-rc` (it must keep the RC discipline its rewrites
  inherit, and the balance verifier re-checks the module after it). A
  pass may not sit before RC insertion by accident: the phase
  declaration is what the pipeline checks, and a pass whose rewrites
  need the pre-insert window but declare `post-rc` is rejected by the
  pipeline builder, not silently misplaced.

## Decision 4 — the migration order, gated

The substrate lands first, then passes migrate in descending payoff.
Each step is separately gated, and the pipeline runs old and new side by
side until the gate clears:

1. **The substrate.** `lower`/`legalize` over structured SSA with block
   arguments, the dominator tree, use-def chains, the loop tree, and the
   range/effect/ownership declarations of Decision 3 — demonstrated on
   the numeric-loop regions the later passes target. The dev spike
   (the compiler test tree's `ssair.ts`, its `ssair.test.ts`) was this
   step's evidence of shape: construction, dominance and use-def queries,
   a GVN-and-fold rewrite, and a legalized round-trip through the real
   emitter on a post-RC body. It lived outside the production pipeline
   by design; wiring it to a pass-manager hook was the next step's first
   change, made through the pipeline builder's registry, not by editing
   the compile tail.
2. **Constant propagation and GVN** (today `constprop.ts`). The
   highest-payoff, lowest-risk pass, and the one whose MIR twin already
   states the fold tables this record defers to. The OIR version
   replaces the per-region binding tables and the block-local GVN-lite
   with global value numbering over the def-use graph, with the
   join-merge law (a binding either arm killed joins as killed) falling
   out of block arguments instead of a special-case merge rule. *Wired
   behind the gate:* the substrate is productionized under `src/oir/`
   (`form.ts`, `fold.ts`, `legalize.ts`, `constprop.ts` — the test-tree
   spike is that surface's compatibility spell), the pipeline carries
   the step as the `oir-constprop` descriptor registered directly after
   the MIR `constprop` (which stands down under `optPipeline: "oir"` —
   exactly one constprop path touches any one function; a function the
   conversion bails on takes the MIR pass's own per-function treatment
   inside the OIR step), the internal configuration
   (`ProjectOptions.optPipeline`, carried in the pipeline overrides bag)
   selects the engine, and `tools/oir-parity.mjs` is the differential
   gate. The modeled surface is straight-line + `if` + `blockScope` over
   the declared-pure leaves; a `while`-bearing body bails until the loop
   passes themselves read this form (steps 3-6) — the step-2 A/B
   (`lab/results/oirgvn-round1.json`, `oirgvn-round2.json`) measured the
   alternative as a cliff: a converted loop re-spells the update and
   condition the downstream loop passes match (the bounds elision, the
   pre-sizing rewrite, the LCG unroll, the unroll, the hoist, the
   strength reduction, the vectorizer — every one a MIR pass keyed to
   the lowerer's spelling), so the function kept the GVN's intrabody win
   and lost those passes' whole payoff, up to 30x on the fir kernel.
   The OIR fold table is the conservative subset (integers wrap and
   fold, comparisons fold; floats fold under the MIR table's finiteness
   law — finite operands and result, f32 per operation (`Math.fround` on
   the emitted values the fold's constants already are, never one
   rounding over an f64 chain) — while
   the order-sensitive float ops never common; the NaN/-0 law) until a
   widening carries its own gate evidence. The gate forced two
   materialization laws the legalize owns, both pre-RC spelling
   contracts rc-insert already reads elsewhere: a brk-bearing loop's
   exit takes no block arguments — its values route through the loop's
   carrier slots (the header's arguments, whose rows the enter/latch
   stores maintain), each brk edge spilling its own value into the
   carrier before the brk, because the instructions after a `while` run
   on brk exits too and a false-edge hand-off placed there would clobber
   them; and every heap block-argument row carries a function-entry
   uninitialized `declareLocal` homing record, because a first store
   inside a branch frame would home the slot in that frame and
   rc-insert's frame-end drop would release the carried value while the
   join still reads it (the contract the inliner obeys by declaring its
   region carriers before the region). The materialization also patches
   a join's or back edge's single scalar redefinition directly into the
   carried slot — the naive temp-plus-edge-store spelling is semantically
   identical but is a shape the loop rewrites' matchers never held, and
   the direct store keeps the legalized body at the spelling those
   passes read when the loop surface returns with steps 3-6.
3. **Bounds and range elision** (today `bounds.ts`). The range analysis
   produces facts once; elision consumes them. The compound-condition
   proofs the MIR pass re-scans per shape become ordinary
   dominating-condition queries.
4. **LICM / hoisting** (today `hoist.ts`). The hoist's allow-lists
   become effect declarations: an operation hoists out of a loop when
   its effect class allows it, its operands are loop-invariant values
   (a dominance query), and its traps stay on their paths. The
   per-receiver alias identity the stage-C scan carries becomes an
   alias fact on the values.
5. **Strength reduction** (today `strength.ts`). Induction variables
   are header block arguments with one def; the base-plus-step
   rewrites read the loop tree, and the frozen-value law becomes a
   dataflow fact (a value whose chain never reaches the induction)
   instead of a copy-chase.
6. **Unrolling** (today `unroll.ts`, with the legacy LCG-recurrence
   pass beside it; both live on the substrate now —
   `oir/unroll.ts` carries `oirCountingUnrollLoops` and
   `oirLcgUnrollLoops`, the MIR treatments `mirunroll.ts` and
   `mirlcgunroll.ts` beside them). The counting-loop unroll reads trip
   counts from the range analysis on the loop tree. The growth budget
   and the size level's stand-down carry over unchanged.
7. **SIMD vectorization** (today `vec.ts`). Last, highest-risk, and
   the pass whose MIR form is most spelling-bound. Legality comes from
   the declared analyses (dependence distance on the loop tree, alias
   facts on the receivers, trip bounds from ranges) and profitability
   from a target cost model: the element type must map to a lane
   operation the tier's surface carries, the windowed main loop must
   beat its scalar body on the engine record, and the legal scalar
   fallback (the original body as the tail, the current rewrite's law)
   is always emitted — a refused vectorization keeps the scalar loop,
   exactly as today. An off-tier build refuses by capability, before
   cost, byte for byte.

**The gate, every step.** New and old run behind internal pipeline
configuration (`optPipeline: "legacy" | "oir"`, default `legacy` —
internal configuration of the pass manager, not a public flag). The
differential harness compiles the whole corpus — the claimcheck probe
set, the examples, the std test programs, the lab kernels — under both
pipelines at every opt level and compares: stdout bytes, exit codes,
trap records, `__rho_live_objects` at exit, and the bit patterns of
every float answer (NaN payloads and `-0` included). The parity law is
semantic, not byte-identical: an OIR pass may produce different bytes
(its point is to), and when it does, the A/B record names the shape and
the measured win or loss. Byte-identical refusal pins (a shape a pass
deliberately does not take) stay pinned on the legacy pipeline, which
keeps running until the last pass has migrated and soaked for one
release cycle — then retirement of the legacy path is a deliberate
amendment of this record with the differential gate's last green run
cited. `--opt none` never changes: it remains the lowering-plus-RC
scalar oracle both pipelines are debugged against.

## Decision 5 — ownership, surface, and what this record forbids

- **OIR lives in the compiler package**, under `src/oir/`, and obeys the
  browser-compatibility law — no Node-only APIs, bundleable like the rest
  of `@play-rho/compiler`. The first production pass ships on it at
  migration step 2 (behind the gated configuration); nothing is exported
  from the package's public barrel and nothing ships in the npm surface,
  and the test-tree spike (`ssair.ts`) is the production modules'
  compatibility spell, never an import of src/.
- **The old pipeline is a semantic oracle, permanently for `none`, for
  the migration's length for `speed`/`size`.** Differential evidence is
  the acceptance bar of every step; a step whose gate has not cleared
  does not flip the default, and the flag exists so the flip is a
  configuration change, not a code event.
- **No hidden rewrite after release.** After 0.1.0, the architecture
  this record names changes only by amending this record — a new
  decision section with its own evidence — never by a pass creeping
  onto a different substrate or a pipeline reordering that the pin
  suite cannot see. The pass registry's descriptors and this
  record's dialect declarations are the two halves of the same contract:
  the manager owns *when* passes run, this record owns *what they may
  assume*.

## Decision 6 — amendment: the substrate is the pipeline (2026-12-29)

Decision 4's last gate cleared, and this section is the amendment its
own retirement law names ("retirement of the legacy path is a
deliberate amendment of this record with the differential gate's last
green run cited"): the structured-SSA substrate is the optimizer's only
pipeline, the seven legacy loop passes are deleted from the tree, and
the owner's 2026-12-28 decision ("the optimizer moves whole — one
release, every optimizing pass, each pass's legacy file deleted in the
slice that moves it") is executed.

- **One pipeline.** The optimizing levels run the substrate's seven
  loop-pass drivers — `oir-constprop`, `oir-bounds`, `oir-lcgunroll`,
  `oir-vectorize`, `oir-unroll`, `oir-hoist`, `oir-strength` — with no
  engine gate anywhere. Each deleted legacy file (`constprop.ts`,
  `bounds.ts`, `hoist.ts`, `strength.ts`, `unroll.ts`, `lcgunroll.ts`,
  `vec.ts`) survives as its driver's per-function MIR bail treatment
  under `src/oir/mir*.ts`; the treatment a converted function never
  double-runs. Decision 4's steps 1-7 are complete; the "(today
  `x.ts`)" pointers in its steps named the pre-move files.
- **The surface is unchanged.** `optPipeline` — the internal
  configuration, its override-bag entry and its `"oir"` value — is
  removed from `CompileOptions` and `ProjectOptions`: it was never a
  CLI flag, a manifest key or an environment variable, and pins refuse
  each spelling (`packages/compiler/test/oir-flip.test.ts`,
  `packages/cli/test/cli-negative.test.mjs`'s flip describe). `--opt
  none` never changed: it remains the lowering-plus-RC scalar oracle.
- **The gate's last green run, cited.** The last green pre-flip sweep —
  1044 comparisons, 0 divergences, 0 census reds, every opt level, both
  SIMD axes, both engines (`lab/results/oir-parity-2026-12-29-cure.json`)
  — recorded the legacy oracle's observable face
  (`lab/results/oir-baseline-2026-12-29.json`: stdout/stderr digests,
  exit status, trap shape, `__rho_live_objects`, module hashes, the
  wasmtime leg where both engines agreed). The moved pipeline holds to
  that recorded face over the whole corpus at every opt level on both
  SIMD axes: 1044 comparisons, 0 divergences, 0 census reds, verdict
  GREEN (`lab/results/oir-parity-2026-12-29-flip-vs-baseline.json`).
  That sweep is the green run this amendment cites, and the
  recorded-face gate (`tools/oir-parity.mjs --vs-baseline`) is the
  standing differential gate.
- **The census is a gate of its own.** No function declines conversion
  for a loop, for any reason: the sweep's `census-red` verdict fails
  the gate on a decline of any spelling over the whole corpus at every
  opt level and SIMD axis (0 census reds in the cited run), and the
  compiler suite's conversion census
  (`packages/compiler/test/oir-constprop.test.ts`) holds the pipeline's
  bail tally to the pinned lawful set — a new decline cannot hide
  inside an already-pinned reason.
- **The per-pass table is the registry's.**
  `spec/internals/pipeline.md`'s table lists every pass on the
  substrate with its phase, dialect, levels and owner, and the drift
  pin (`tools/pipeline-passes.test.mjs`) holds it to the pass registry
  (`packages/compiler/src/pipeline.ts`'s `PIPELINE_PASSES`): a pass
  added without its row, a row left behind by a rename, or a cell that
  does not spell the descriptor reds.
- **A planted regression fails the gate.** The harness tests itself:
  `tools/oir-parity.test.mjs`'s planted-regression describe corrupts
  each recorded observable in turn — the stdout digest, the exit
  status, the exit leak count, the none-level module hash — and holds
  the same comparison path the gate runs to answer `divergence` with
  that kind. A moved pass that changes any observable cannot ride
  through the differential as ok.
- **The compile-time margin.** The recorded retakes read the moved
  pipeline's whole-corpus compile wall at 1.52-1.61x the recorded
  legacy oracle's, the per-program worst 2.47-2.67x
  (`lab/results/oir-parity-2026-12-29-cure.json`,
  `lab/results/oir-parity-2026-12-29-flip-gate.json`,
  `lab/results/oir-parity-2026-12-29-flip-vs-baseline.json`; each
  record's `machine` block names its loadavg — 6.3-11.7 on 12 cpus,
  all loaded windows, and the worst program's legacy wall is an 8 ms
  compile). The margin: **within 1.6x whole-corpus and 2.7x on the
  per-program worst** of the recorded legacy oracle's, stated off
  those runs; a quiet-window retake re-states it, and every record
  carries its run's load so the number's machine context travels with
  it.
- **What the gate's record now carries.** The baseline was re-taken on
  the cured tree (`lab/results/oir-baseline-2026-12-29.json`; the
  writer's `--baseline-out` mode restored for the purpose, refusing a
  red run): the counting cures after the flip-era sweep legitimately
  moved the none-level RC spelling on the shapes they reach, and the
  corpus's standalone group now spells the fixed display path the
  fixture group always did — the checkout layout no longer lands in
  the bytes, so the recorded face is checkout-stable and the gate
  reads green from whatever tree runs it
  (`lab/results/oir-parity-2026-12-29-recheck.json`: 1044 comparisons,
  0 divergences, 0 census reds, 0 compile errors, 0 baseline misses).
  The diagnostic record that caught the layout artifact is
  `lab/results/oir-parity-2026-12-29-margin.json` — 281 none-level
  byte divergences with every behavioral row green, the artifact
  proven and cured rather than absorbed.

## Status

Accepted for the 0.1.x development cycle, under the owner's 2026-12-28
decision above; amended 2026-12-29 by Decision 6 — the optimizer moved
whole, and the substrate is the pipeline.

- **The substrate converts every function.** The loop surface is in:
  `while` builds the loop tree and the block arguments over loop-bearing
  bodies, `switch` models as the multi-way branch, the
  break/continue/leave edges and the loop-carried borrowed receivers
  convert, and no function declines for a loop — the pass-level loop
  decline and the loop bail shapes are gone. The census is zero declines
  over the whole corpus, any reason: the value-struct `mut self`
  writeback channel converts (the emitter reads the self row off the
  local table at every return site, so the channel lives outside the
  body and the construction materializes every group-row store
  verbatim); a plain scalar row's read with no incoming definition is
  the wasm local's zero-init read (the labeled break/continue flag's
  `flag != 0` test before the flag's first store relies on exactly
  that), modeled as an undefined value node the fold and the GVN never
  assume, with every dissolved write to such a slot re-materialized at
  its position (the cell fixup — the row the synthesized reads spell
  must hold what the original stores put there); the dead tail after a
  fully diverged construct (the total match's residual drop/return
  spelling) synthesizes its reads instead of refusing; and a join whose
  slot is not uniform across the incoming paths drops the slot from the
  join's env — the continuation's reads re-derive it (the zero-init read
  for a scalar row, the record's read-time refusal for the rest),
  because keeping the present edge's value bound the continuation's
  reads — and so the fold — to a value the missing path never holds.
  The bail census the pipeline tallies
  names only the lawful function-level shapes (the guarded-defer
  replays; an extern is skipped, never bailed), and the census is a
  gate of its own: the differential sweep's `census-red` verdict fails
  the gate on a decline of any spelling over the whole corpus at every
  opt level and SIMD axis, and the compiler suite's census pin holds
  the tally to the pinned set.
- **The facts layer is landed.** `src/oir/facts.ts` computes the
  declared analyses once per function behind one query interface — the
  callee summaries (`paramWrites`, `paramBorrowable`), the call-free
  regions, the alias facts, the contiguity shapes, the ranges and the
  dominating-condition length relations — and the moved passes read the
  queries instead of re-deriving per-shape recognizers. The four
  `rcborrow` escape summaries are already replaced by it (the two
  read-only rewrites read `paramBorrowable` and `paramDropsOf` through
  the analysis cache), and `bounds` reads the identity bridge and the
  ranges; the bounds pass's per-shape rescans go with its own move.
- **The pass moves are in flight in decision 4's order.** Each pass
  lands behind the differential gate (`tools/oir-parity.mjs`, fast leg
  `tools/oir-parity.test.mjs` — the corpus at every opt level, SIMD on
  and off, under Node's WebAssembly and wasmtime, with the census-red
  law and the compile-time A/B in the record; the records live under
  `lab/results/`) and deletes its legacy file in the same slice. The
  step-2 engine's rewrites carry the moved constprop's own laws now —
  the bounded orphan cleanup, the agreeing-join merge (a block argument
  whose every incoming edge hands the same constant folds as that
  constant; a spill-carried argument never does — the brk routing
  writes the row after the hands), and the step-spell law's hand-off
  protection — all gated by the differential sweep. The pipeline flip
  itself (the constprop descriptor running the moved pass for every
  engine, the legacy file deleted) is staged behind the bounds pass's
  move: the moved spelling reads the loop carriers directly in the
  access calls' index arguments, and the bounds elision's per-shape
  producer chases do not yet follow (the elision loses on the loop
  accesses the moved spelling feeds it) — closing that gap is the
  bounds pass's move onto the facts interface, the migration's next
  slice, after which the flip lands with the legacy file's deletion.
  `legacy` stays the default and the byte-identity baseline until the
  last slice's gate clears; `--opt none` remains the scalar oracle both
  engines are debugged against.
- **The vectorizer's legality half has moved (slice 3d, the migration's
  last pass).** `src/oir/vec.ts` plans each candidate on the form — the
  counting law from the loop tree (one carried induction stepped +1, a
  constant seed, the bound stable by dominance), the unit-stride law
  from the def-use graph, the dependence law over (write, op) pairs
  through may-alias receivers (distance 0 same-phase, distance a step
  multiple aligned by one runtime conjunct, store-store pairs included —
  the pair class the legacy alignment law did not state), and the range
  law as per-receiver hoisted conjuncts (the legacy build chase and the
  stretch-guard discharge were optimizations of that law; the conjunct
  is emitted instead) — and the emission spells the same hand-written
  std/simd MIR shapes into the same pre-insert slot through the `oir-
  vectorize` descriptor (the legacy `vectorize` descriptor stands the
  oir engine down; a function the conversion bails on takes the legacy
  walk inside the step, exactly one vectorizer per function). The lane
  vocabulary, the reason texts and the remark surface are shared with
  `vec.ts` by export, not copied; the legacy file stays until the flip
  (decision 2's law). The staged gap named above shows here: slice
  windows under this pipeline keep a checked access in the body (the
  bounds elision's per-shape chases do not follow the legalized
  spelling yet), the flat-body law refuses with `body shape`, and the
  scalar tail keeps the loop exact until the bounds pass moves. The
  fixed-array frame-slot dispatch windows decline with their own reason
  (`fixed-array dispatch`) — recorded as owed, a rewrite of their own.
  Gate evidence: the full differential sweep green at every opt level
  with SIMD on and off (`lab/results/oir-parity-2026-12-29-vecslice.json`,
  942 comparisons, 0 divergences), and the three-arm A/B on the SIMD
  corpus shapes — scalar / legacy-vec / oir-vec, V8 and wasmtime, stdout
  bit-equality enforced, compile-time recorded
  (`lab/results/oirvec-vecslice.json`).

## Status — the port slice (2026-12-29)

- **The vectorizer's per-lane capability is on the substrate.** The
  induction-bound store-free reduction and THE COMPUTED BASE (an offset
  base the body spells inline — `i * n` under `a[i * n + t]`, the
  reduction walks' addressing — admitted as a write-once pure i32 chain
  whose leaves are loop-stable, hoisted into one fresh prelude temp per
  distinct chain) now fire identically under the `oir` engine and the
  legacy oracle, with the range law per (receiver, base) pair — one
  conjunct per distinct chain on one receiver (`a[i*n+t]` beside
  `a[j*n+t]`). The chain's node defs join the site's plumbing set, so
  the body walk never plans them as window ops. Pinned by the
  substrate-side legs (`packages/compiler/test/oir-vec.test.ts`, the
  induction-bound reduction suite: the width-2 `f64x2_mul` reduce over
  two computed bases, the bit-identity sweep at 11 sizes, the staying
  refusal).
- **The unroll slots match the legacy order.** The moved unroll ran both
  shapes at the LCG slot — BEFORE the vectorizer — so every counting
  loop the unroll took reached the vectorizer re-spelled at step 2 and
  the vector tier declined (`step is not +1`) across the board; the
  step-2 A/B's cliff shape, silent because the differential gate
  compares semantics, never performance. The split puts `oir-lcgunroll`
  at the `lcgunroll` slot (the growth window's first rewrite, before
  the unswitch and the vectorizer) and `oir-unroll` at the `unroll`
  slot (after the vectorizer), each judging only its own shape, each
  bailing to its own MIR treatment — the slots and the order the
  legacy pipeline spelled, pinned by the unroll-slot leg.
- **The default flip stayed gated at this slice's end.** The full
  differential sweep on the port slice reads RED — 108 divergences
  (stdout-drift 100, ended-drift 8) over 1044 comparisons at every opt
  level and SIMD axis under Node's WebAssembly and wasmtime
  (`lab/results/oir-parity-2026-12-29-flip-port.json`, the same
  fingerprint as the reverted flip attempt's gate). The isolation
  matrix, by stubbing one pass at a time on `examples/arc-dial.rho` and
  `examples/compress.rho` at the `size` level: the full substrate
  pipeline answers wrong (`dial ring covered 0 pixels`,
  `round-trip=false`); `--opt none` answers right; stubbing
  `oir-constprop` alone answers right; stubbing `oir-bounds` alone
  answers right; stubbing either one ALONE leaves the other's
  round-trip running and answers right; both round-trips running — even with every bounds proof route
  disabled (the renames, the prelude, the counting window, the
  dominating condition, the fixed arrays, the slice groups each
  refused) — still answers wrong. So the defect is the COMPOSITION of
  the two legalize round-trips (`oir/constprop.ts`'s and
  `oir/bounds.ts`'s — a body legalized twice re-materializes
  wrong), not any single proof: none of the moved passes' own tests
  caught it (each drives one step), and the narrowed sweeps before
  this slice (942 comparisons) never met these programs. The
  bounds proofs are exonerated as the trigger; the bulk rewrites, the
  pre-size pass, the hoist, the strength reduction, the coalescer and
  the borrow rewrites are exonerated too (stubbing each keeps the
  wrong answer). The cure belongs to the construction's own law
  (decision 2: `legalize` is `lower`'s inverse plus the rewrites — a
  twice-legalized body must be semantically the once-legalized one),
  and it gates the flip: the differential gate's green run is the
  flip's own acceptance line, and the default stays `legacy` until a
  cure lands and the sweep reads green over the whole corpus.

## Status — the cure slice (2026-12-29)

- **The round-trip composition is cured, and the round-trip law is
  idempotent over the construction's own output.** The reducer landed at
  a two-arm match used as an expression (`let a = match v { 1 => 10, _
  => 20 }` printing `a=0` under the substrate against `a=10` under the
  oracle) and the mechanism split in three, all construction defects
  spelled in `oir/form.ts` + `oir/legalize.ts`:
  - The zero-init hand-off. `legalize`'s `emitEdgeStores` skipped every
    `undef` hand-off store — the law written for the declared-
    uninitialized slot's value, where skipping is right because no path
    wrote the row. But the zero-init reads also produce `undef` values,
    and their meaning is "read the row itself": the twice-converted
    bodies meet them where the first legalize's declared-uninit skips
    left a row stored on one incoming path only, the second conversion's
    non-uniform-join recovery reads it zero-init, and the read hands
    across the next join. The value now carries a `zeroInit` mark (only
    the zero-init synthesis sets it — the declared-uninit declares leave
    it off) and `emitEdgeStores` spells the row copy for a marked
    hand-off, edge stores and brk spills alike.
  - The read-synthesis law keys on the CURRENT BLOCK's structural
    reachability, never on a walk-wide flag. The builder kept one sticky
    dead-walk flag set whenever a join took no edge — a total match's
    residual arm being `unreachable` beside the matched arm's
    `leaveBlock` out of the inliner's blockScope, a shape the first
    legalize's own output carries — and the flag stayed on across the
    scope's live continuation: every later LIVE hand-off whose value had
    no env entry spelled a skipped store (the dial's stroke counts and
    the PNG round-trip answered 0/false while the mask painted right).
    Reachability is exact where the flag was blunt: the entry starts
    reachable, an edge from a reachable block marks the successor, and
    the dead tail after a fully diverged construct — the fall-off
    `return` of a total match's uninit carrier, the whole chain of joins
    fed only by unreachable joins — synthesizes because its block has no
    reachable inflow, while the scope's cont after a live body's leave
    reads defined values.
  - The zero-init read covers the declared-uninitialized scalar row. A
    live read of a scalar row whose env holds the declare's undef was
    refused (`read-before-write`) wherever the walk was live — the
    poisoned walks had tolerated it, so the corpus's total-match
    functions (`errText` and its audio kin) converted only through the
    bug. The wasm-local law extends: a scalar declare materializes
    nothing and the row holds the zero until a store writes it, so the
    read is the zero-init read — synthesized marked, exactly like a read
    with no env entry. A heap or group row's read before any write has
    no defined meaning and still refuses (the record's bail law,
    decision 1).
  The pins live in `packages/compiler/test/oir-constprop.test.ts`'s
  twice-converted describe (the two reduced witnesses — each verified
  red against the pre-cure build — plus the construction idempotence
  pin: the substrate pass driven twice over one module answers as the
  once-driven one, RC balance included, over a slice of loop-carried,
  break-routing, switch-join, scope and heap-carrier shapes). Gate
  evidence: the full differential sweep green at every opt level and
  SIMD axis under Node's WebAssembly and wasmtime — 0 divergences, 0
  census reds over 1044 comparisons
  (`lab/results/oir-parity-2026-12-29-cure.json`). The sweep's green run
  is the flip's acceptance line; the flip itself (the default, the
  legacy deletions, `optPipeline`) was the next slice's gate.

## Status — the flip slice (2026-12-29)

- **The flip landed: one pipeline.** The default build runs the
  substrate's seven loop-pass drivers (`oir-constprop`, `oir-bounds`,
  `oir-lcgunroll`, `oir-vectorize`, `oir-unroll`, `oir-hoist`,
  `oir-strength`) with no engine gate anywhere; the seven legacy pass
  files are deleted from `src/`, each surviving as its driver's
  per-function bail treatment under `oir/mir*.ts` (the MIR treatment a
  converted-function law never double-runs). `CompileOptions.optPipeline`
  and its override-bag entry and `"oir"` value are gone from the surface
  — they were never a CLI flag, a manifest key or an environment
  variable, and the pins refuse each spelling
  (`packages/compiler/test/oir-flip.test.ts`,
  `packages/cli/test/cli-negative.test.mjs`'s flip describe). The
  per-pass table regenerates from the source with its drift leg
  (`tools/pipeline-passes.test.mjs`, `spec/internals/pipeline.md`).
- **The differential gate rides the RECORDED legacy-oracle face.** With
  the legacy pass files gone there is no live second engine to compile
  against, so the gate's comparison target is the baseline the last
  green pre-flip sweep recorded (`lab/results/oir-baseline-2026-12-29.json`:
  stdout/stderr digests, exit status, trap shape, `__rho_live_objects`,
  module hashes, the wasmtime leg where it ran — both engines agreed on
  every row, so the row is either engine's face). The recorded-face gate
  (`tools/oir-parity.mjs --vs-baseline`) holds every observable output
  of the whole corpus at every opt level on both SIMD axes to those
  digests; the none level's module hash is pinned exactly (no optimizing
  pass runs there on either side of the record). `--opt none` remains
  the live scalar oracle it always was; the optimizing levels' behavior
  is held to the recorded face. The pre-flip green sweep ran 1044
  comparisons with 0 divergences and 0 census reds (the cure slice's
  record, `lab/results/oir-parity-2026-12-29-cure.json`); the flip's own
  sweep and its verdicts live in the dated record beside the baseline.
- **The compile-time margin.** The A/B joins the flipped tree's compile
  walls against the pre-flip green sweep's LEGACY walls per (label, SIMD
  axis) (`compile_ab` in `lab/results/oir-parity-2026-12-29-flip-vs-baseline.json`,
  joined off the baseline's `__abRecord`). The recorded retakes ran on a
  LOADED machine (the 1-minute average rode 10-13 throughout, an
  unrelated project holding cores): the whole-corpus ratio reads 1.555x,
  1.563x and 1.599x across the three retakes, the per-program worst
  2.3x-4.4x. Those numbers state the loaded bound, not the margin — the
  acceptance line names a margin read off a quiet window, and the quiet
  retake is open until the machine rests. (The loaded first sweep's
  1.559x was already rejected for this reason; the retakes repeat the
  finding with the load named in each record.)
- **The three-tax line holds through the moved passes.** Item 169's
  shapes re-measured on the flipped tree against the pre-flip tree
  (best-of-5, minimum across interleaved rounds, 65536-element f32
  loops): the field-path access 1.02x, the parameter-bound loop 1.04x,
  the length-bound loop 1.03x — within the run-to-run noise. The
  trait-method shape's probe did not reproduce the reference program's
  spelling and is unmeasured here; the inliner and devirtualizer are not
  moved passes.
- **The capability accounting is a named residue, not a claim.** The
  legacy pass suites' IR-fingerprint pins (~32 across
  `bounds`/`constprop`/`hoist`/`strength`/`unroll`/`lcgunroll`) name
  shapes the substrate proves differently or does not yet prove. They
  fail IDENTICALLY on master's oir engine (37 of the 179 fingerprint
  tests, measured by inverting the engine gates on a throwaway copy of
  master's build and running the same files) — the port slices gated
  these suites on the legacy engine and the differential gate (behavior)
  never reads IR shapes, so the residue predates the default flip; the
  flip only surfaced it as the default suite's reds. The named classes: the
  snapshotted-length `while` bound (`let n = a.len(); while i < n`),
  `Bytes` write renames, compound conditions (`&&`/`||` spines over
  reads), the build-law voiding edges (a foreign call, an alias parked in
  a multi-write local, a second build loop), affine-offset details; the
  downstream strength/unroll misses ride these (the register claims
  sites the bounds pass did not elide). Two measured size pins outside
  the six files ride the same accounting and were missing from this
  paragraph's first count: `const-use.test.ts`'s luma-fill push probe
  (recorded 6191 against the legacy pass's output; the flipped tree
  answers 6161 — the substrate folds the push shape 30 bytes tighter)
  and its set-fill probe (recorded 5834; the flipped tree answers 5974
  — the substrate's set-value reposition does not yet lift the
  four-channel byte-set shape, ~35 re-materialized chain links at ~4
  bytes apiece). Both pins' value and refusal neighbors pass and the
  differential gate holds the observable face corpus-wide, so the
  deltas are size, not behavior; the pins stay red pending the
  substrate cure exactly like the fingerprints, and this paragraph is
  their record. The measured run-cost of the
  biggest named miss: the snapshot-bound loop answers ~1.28x the legacy
  pipeline's at best-of-interleaved-rounds (the len-bound and
  param-bound shapes hold at ~1.03-1.04x). Where the substrate refuses a
  site legacy refused, its proof runs the other way — the substrate
  renames sites legacy kept (the pop-gap shape) — and the compiled
  program still traps exactly as the checked spelling does (the
  differential held this over the corpus); whether the emit seam or the
  facts law is the load-bearing guard there is open with the residue.
- **The conversion's memory growth on big bodies is measured, named,
  and the deep-match leg's wall.** The substrate holds a function's
  form, MIR body and legalized output together through its pass, so a
  body whose legalization is huge costs the whole span of it:
  compiling the soak shape (the 20000-arm match in a counting loop)
  SIGABRTs at 4.5 GiB after 53 s on the moved default against legacy's
  460 MiB in 1.8 s. The accumulation split is measured per file
  (2026-12-29, each under the runner, alone): `strength.test.ts`
  completes (75 s, peak 4330 MiB process under an 8192 MiB name) and
  reds only on the named residue above; `locals-ceiling.test.ts`
  passes its three pins with an 8192 MiB V8 heap named (peak 7010 MiB
  process, 56 s) and dies at the engine's 4192 MiB default heap — the
  heap name now rides the compiler package's test scripts; and
  `stack-safety.test.ts` cannot complete on a 24 GiB machine — an
  8192 MiB heap OOMs at 7.7 GiB heap in the bounds-elision leg's
  writer Map after 116 s, a 12288 MiB heap climbs to 13248 MiB RSS and
  is killed at 395 s — because the GVN's per-commons `replaceUses`
  walk is superlinear in the arm count (the file's own comment names
  the incremental use-list as the cure). Until that cure lands, the
  soak leg (`pnpm test:soak`) stays red by measurement.
- **Item 184 stays open on its own acceptance lines.** The gate line,
  the census line, the surface pins and the per-pass table hold —
  Decision 6 is their citation; the full-suite line reds on the
  fingerprint residue and the soak leg's memory wall, and the
  compile-margin line is stated under a named load with the quiet
  window's re-read open. The residue's cure is substrate work (the
  facts layer lifting the legacy matcher's remaining shapes, or the
  honest re-pointing of the fingerprint pins with the deltas this
  section names), and the deep-match soak wall is the fold/GVN move's
  own slice.
