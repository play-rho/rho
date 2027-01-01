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

Conversion bails wholesale — the pass stands down for that function and
the function keeps its original MIR body — whenever the region carries a
shape the conversion does not model (an unsupported instruction kind, a
VALUE slot read with no incoming definition on any path, a control shape
outside `if`/`while`/`blockScope`/`break`/`continue`/`return`). The
whole-row release family is the modeled exception, not a bail shape: a
`drop` of a row whose value the path already consumed reads the row's
own zeroed cell (the emitter's move-out law zeroes the cell behind every
consume; `rho_drop(null)` is the runtime's documented no-op), and the
guarded `dropGuarded` is the null-safe release form outright — the tag
guard is its own init check, so a consumed row's zeroed cell and a row
the path never wrote spell the same null face a live release's guard
does. No
partial conversion ever reaches legalization. A bail is a named
decline-to-unoptimized, never a second pipeline: Decision 7's fallback
retirement deleted the per-function MIR treatments, so a declined
function compiles exactly as the level below the pass would compile it,
and the decline names itself in the pass's census fields. The shapes
the loop construction itself spells (`while` headers with block
arguments, the brk exits' carrier spills, the continue edges) model
whole — the residue cures proved the corpus converts with zero bails,
and the lawful bails left are the function-level machinery the form
cannot see: an extern has no body, the guarded-defer replays reference
the body from outside it, and the substrate size cap and the locals
ceiling gate bodies the conversion cost law refuses.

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

The substrate landed first, then the passes migrated in descending
payoff — the order below, executed whole by Decision 6's amendment.
Each step was separately gated, and the pipeline ran old and new side
by side until the gate cleared:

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
   behind the gate — the wiring as the step landed; the engine gate died
   with Decision 6's amendment, the bail treatment with Decision 7's:*
   the substrate was productionized under `src/oir/`
   (`form.ts`, `fold.ts`, `legalize.ts`, `constprop.ts` — the test-tree
   spike is that surface's compatibility spell), the pipeline carried
   the step as the `oir-constprop` descriptor registered directly after
   the then-live MIR `constprop` (which stood down under
   `optPipeline: "oir"` — exactly one constprop path touched any one
   function; a function the conversion bailed on took the MIR pass's
   own per-function treatment inside the OIR step), the internal
   configuration (`ProjectOptions.optPipeline`, carried in the pipeline
   overrides bag) selected the engine, and `tools/oir-parity.mjs`
   remains the differential gate. The modeled surface at the step's
   landing was straight-line + `if` + `blockScope` over the
   declared-pure leaves; a `while`-bearing body bailed until the loop
   passes themselves read this form (steps 3-6, landed since) — the
   step-2 A/B
   (`lab/results/oirgvn-round1.json`, `oirgvn-round2.json`) measured the
   alternative as a cliff: a converted loop re-spells the update and
   condition the downstream loop passes match (the bounds elision, the
   pre-sizing rewrite, the LCG unroll, the unroll, the hoist, the
   strength reduction, the vectorizer — every one a MIR pass keyed to
   the lowerer's spelling), so the function kept the GVN's intrabody win
   and lost those passes' whole payoff, up to 30x on the fir kernel.
   The OIR fold table landed as the conservative subset (integers wrap
   and fold, comparisons fold; floats fold under the MIR table's
   finiteness law — finite operands and result, f32 per operation
   (`Math.fround` on the emitted values the fold's constants already
   are, never one rounding over an f64 chain) — while the
   order-sensitive float ops never common; the NaN/-0 law); a widening
   carries its own gate evidence, and the widening to the MIR set
   landed under that law with the differential sweep green — the
   Status section's size-pin accounting names its measured face. The gate forced two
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
   passes read — the loop surface returned with steps 3-6, and the
   spelling held.
3. **Bounds and range elision** (today `bounds.ts`). The range analysis
   produces facts once; elision consumes them. The compound-condition
   proofs the MIR pass re-scans per shape become ordinary
   dominating-condition queries. The parameter-bound tax's cure is the
   range-fact law's route B: a loop whose bound the analysis cannot tie
   to a length (a plain parameter, ascending step +1, natural latches
   only, no break and no return, a constant seed — zero or a positive
   equivalent range — a body holding nothing but element accesses,
   length reads and scalar arithmetic) gains a ONE-TIME prelude at
   entry — `bound <=_s recv.len()`, or the min-length decision chain
   when the frame walks two receivers — proving every access in range
   once, in place of the per-element check. The prelude preserves the
   first-trapping-site law exactly: a trapping input traps with the
   checked spelling's stdout bytes, exit face and trap record (the
   chain spells the checked spelling's first out-of-range access —
   index word, length word, span, the seeded window naming
   `max(seed, len)` — decided where two receivers' lengths order it, a
   tie breaking to the body-first access), and a non-trapping input's
   results are bit-identical. The range fact dies — the checks come back — when the
   length the prelude read could move across the window: any call that
   could write the receiver through an aliasing parameter (the callee
   summaries; an unknown callee and an indirect call count as writes),
   any reassignment of a slice row. A bound the body itself redefines, a
   non-monotone induction, a negative seed, a body holding any other
   call — every shape whose first out-of-range access the chain cannot
   spell — refuses the prelude whole and keeps the checks. When in doubt
   the checks stay: a missed elimination is a missed optimization, a
   wrong one is a miscompile — the facts layer's corruption seam plants
   wrong facts and the mutation tests hold every plant observable at the
   gates the pass feeds.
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
   `oirLcgUnrollLoops`; the MIR treatments that rode beside them were
   deleted by Decision 7's fallback retirement). The counting-loop
   unroll reads trip counts from the range analysis on the loop tree.
   The growth budget and the size level's stand-down carry over
   unchanged.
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

**The gate, every step.** While the migration ran, new and old ran
behind internal pipeline configuration (`optPipeline: "legacy" | "oir"`,
default `legacy` — internal configuration of the pass manager, not a
public flag; the record then carried that override, and Decision 6's
amendment removed it). The differential harness compiled the whole
corpus — the claimcheck probe set, the examples, the std test programs,
the lab kernels — under both pipelines at every opt level and compared:
stdout bytes, exit codes, trap records, `__rho_live_objects` at exit,
and the bit patterns of every float answer (NaN payloads and `-0`
included). The parity law is semantic, not byte-identical: an OIR pass
may produce different bytes (its point is to), and when it does, the
A/B record names the shape and the measured win or loss. Byte-identical
refusal pins (a shape a pass deliberately does not take) stayed pinned
on the legacy pipeline, which kept running until the last pass had
migrated and soaked for one release cycle — the retirement that law
named is Decision 6's amendment, cited with the differential gate's
last green run. `--opt none` never changed: it remains the
lowering-plus-RC scalar oracle, the one both pipelines were debugged
against.

## Decision 5 — ownership, surface, and what this record forbids

- **OIR lives in the compiler package**, under `src/oir/`, and obeys the
  browser-compatibility law — no Node-only APIs, bundleable like the rest
  of `@play-rho/compiler`. The first production pass shipped on it at
  migration step 2 (behind the then-gated configuration); nothing is
  exported from the package's public barrel and nothing ships in the
  npm surface, and the test-tree spike (`ssair.ts`) is the production
  modules' compatibility spell, never an import of src/.
- **The old pipeline was the semantic oracle — permanently for `none`,
  for the migration's length for `speed`/`size`.** Differential evidence
  was the acceptance bar of every step; a step whose gate had not
  cleared did not flip the default, and the flag existed so the flip
  was a configuration change, not a code event — the flip Decision 6
  executed, which removed the flag with the legacy path. `--opt none`
  never changed: it remains the lowering-plus-RC scalar oracle.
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
  engine gate anywhere. Each deleted legacy pass source (decision 4's
  steps name them) survived, at this amendment's date, as its driver's
  per-function MIR bail treatment under `src/oir/mir*.ts`; the treatment
  a converted function never double-runs. Decision 7 retires those
  treatments — the mir* files are deleted and a bail keeps the original
  body — the census record cited there being the evidence that they were
  dead code. Decision 4's steps 1-7 are complete; the "(today …)"
  pointers in its steps named the pre-move files.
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
  opt level and SIMD axis (0 census reds in the cited runs), the gate's
  census leg reads the compile's whole per-pass
  `bailCensus` (pipeline.ts's outputs — every substrate pass's
  conversion split, not the constprop counters alone), and the
  compiler suite's conversion census
  (`packages/compiler/test/bail-census.test.ts`) holds the zero-decline
  law over the previously-bailing shapes — a new decline cannot hide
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
  proven and cured rather than absorbed. The fix's remaining seam
  closed on 2026-12-31: the pins' compile spells no `modulePath`, so
  their display path stayed the checkout's absolute path and a
  trap-record-carrying module's hash still moved with the tree's
  location (`lab/results/oir-nonebytes-checkout-path-2026-12-30.json`
  proved it byte-exactly on pin/trap-div-zero@none). The gate's hash
  is now the **normalized display-path law**
  (`tools/oir-parity.mjs`'s `normalizedModuleHash`): the compile's
  display path — the trap record's `[u32 LE length][path]` source-name
  segment and the Result-err epilogue's ` at <file>:<line>:<col>` pool
  suffix, the only places a path lands in the bytes — is masked to a
  stable placeholder before the digest, with exactly the length fields
  that cover it rewritten (the segment's vector LEB, the data
  section's size LEB, the pool object's `len`/`capacity` words and
  tail pad). ONE canonical transformation, applied identically to the
  recorded face and the live compile; every other byte rides the hash
  untouched, an unclassified spelling fails loudly, and a face whose
  hash column predates the law migrates once through
  `tools/oir-parity-hashmigrate.mjs` (the 2026-12-30-retake face
  carried its observable columns through untouched; the wave's
  library-source re-spells had legitimately moved the hash column of
  the library-importing rows, which the migration re-derives — the
  correction to that diagnosis's "all 117 were the path artifact"
  reading is recorded in
  `lab/results/oir-nonebytes-pathnorm-2026-12-31.json`). The full
  differential leg reads green over the whole corpus on the migrated
  face (`lab/results/oir-parity-2026-12-30-pathnorm.json`: 1092
  comparisons, 1014 ok, 30 ok-trap, 24 simd-refused, 24 unbind,
  0 divergences, 0 census reds, 0 compile errors, 0 baseline misses),
  and the mask's pins ride the gate's own test file.

## Decision 7 — amendment: the fallback retirement (2026-12-31)

Decision 6 kept each deleted legacy pass alive as its driver's
per-function MIR bail treatment under `src/oir/mir*.ts` — the
all-or-nothing law's second half, run only on a conversion bail. The
census law turned that safety net into an auditable claim, and the
census has now read zero bails long enough to make the second half dead
code: the bail census over the repo's whole corpus — every example,
every manifest project, every example-test suite, every measurement
kernel, 186 programs, 32,417 functions at the default level — names
ZERO bails across all seven substrate passes
(`lab/results/bail-census-2026-12-31.json`: oir-constprop 32417/0,
oir-bounds 32417/0, oir-lcgunroll 6201/0, oir-vectorize 32417/0,
oir-unroll 6201/0, oir-hoist 8359/0, oir-strength 2132/0, converted
over bailed). The census was run on the pre-deletion tree the same day
and read the same zeros. This amendment executes the owner's
clean-architecture directive: the structured-SSA substrate is THE
optimizer — no hybrid, no fallback.

- **One path per pass.** The seven mir* files under `src/oir/` — the
  mirconstprop, mirbounds, mirlcgunroll, mirunroll, mirhoist,
  mirstrength and mirvec modules — are deleted. On an `OirBail`, each of the seven drivers now keeps the
  function's ORIGINAL body untouched, counts the bail reason in its
  result's census fields, and moves on — the decline-to-unoptimized is
  the whole treatment. A non-`OirBail` error is a real bug and rethrows,
  as before. The lawful gates stay gates: the substrate size cap and
  the substrate-locals-ceiling adoption gate remain named declines,
  never a fallback pass.
- **The vocabulary moves with the pass.** The vectorizer's shared lane
  tables, the flavor/carrier classifiers, the budgets and the
  window-call spellings moved verbatim from the retired MIR vector
  module into
  `src/oir/veclanes.ts` — the substrate vectorizer's own module —
  before the deletion (the ADR's law: a pass's pins move with the
  pass). The hoist's alias-key law moved into its driver the same way;
  the unroll's clone helpers into theirs. `VectorizeRemark` and
  `VectorizeReport` ride `veclanes.ts` now; the public barrel's spell
  is unchanged.
- **The evidence.** The bail census is the record: zero bails on the
  pre-deletion tree, zero bails re-read on the post-deletion tree over
  the same corpus (`lab/results/bail-census-2026-12-31.json`, re-taken
  after the deletion landed). The differential gate holds the observable
  face over that corpus against the recorded oracle
  (`tools/oir-parity.mjs --vs-baseline`); the gate's own suite
  (`tools/oir-parity.test.mjs`) rides green with the fallback gone, and
  the compiler suite's conversion census
  (`packages/compiler/test/bail-census.test.ts`) still holds the
  zero-decline law. A future bail appearing in any census record is a
  finding to widen the substrate for — the treatment side no longer
  exists to absorb it.

## Decision 8 — amendment: the per-function budget rides the measured-linear range (2026-12-31)

The substrate's size gate declined as a cliff. Five gates carried ONE
duplicated 131072 constant — the facts layer's substrate gate
(`facts.ts`'s buildSubstrate, the census's `substrate-cap` answer), the
three per-pass pre-gates (hoist, strength, unroll) that decline before
building their own form, and `legalize.ts`'s move-repair walk — so a
220425-instruction body read oir-bounds 5.9 ms where the 110232-
instruction body beside it read 307.0 ms, while the ungated faces
(constprop, vectorize, emit) scaled linearly through both faces
(`lab/notes/perf-opportunities-2026-12-31.md`'s opportunity 2, the
scan's phase legs in `lab/results/perfscan-ladders-2026-12-31.json`).
The census first: the declines were already per-function, the
construction itself measured near-linear through 262144 with no knee
(`lab/results/facts-cap-curve.json` — the scalar family 2.2x per 2x,
the match family 2.4-2.6x per 2x, both measured cap-off), and the
ungated passes construct over-cap bodies without harm. The cliff was
the budget's VALUE, not a caller gating wrong.

- **One constant, one counter, at the measured span's edge.** The
  smallest sound version: `src/oir/cap.ts` — `SUBSTRATE_INSTR_CAP` =
  262144 (the construction's measured-linear edge) and
  `countBodyInstrs`, the capped early-exit count — shared by the facts
  substrate gate and the three per-pass pre-gates. The decline keeps
  its all-or-nothing law: above the budget the conversion refuses by
  name and the function keeps its original body. What changes is WHERE
  the valve sits — at the measured span's edge instead of its middle —
  so the over-budget body's cost is PROPORTIONAL to the under-budget
  body's where the work is measured-linear, not a discontinuity. The
  move-repair path keeps its own gate (`legalize.ts`'s REPAIR_INSTR_CAP
  = 131072 on the MATERIALIZED body): the repair's per-join state
  unions are the one genuinely quadratic shape in the layer (the
  Status section's soak bullet carries the cure and its records), so
  its decline stays the hard
  law at its own value — one bounded-walk principle, two constants,
  each citing its own record.
- **The rescans the raise forced live.** Raising the budget turned the
  strength scaling pin LIVE (the old budget declined its 8000-loop
  shape and the pin measured the decline, dormant to the slips it
  exists to catch) and it red: the substrate re-spelling had
  re-introduced per-loop rescans the dormancy masked. The cures land
  with the raise: the loop tree owns the per-loop frames
  (`looptree.ts`'s `frameIdsOf`/`frameBlocksOf` — one distribution pass
  per form; membership and block order proven identical to the scans
  they replace on the strength pin's own 205-loop shape,
  `lab/capsmooth-framecheck.mjs`), strength's pointer-row memo builds
  once per form, and bounds' straight-stretch predecessor table builds
  once per pass run. The strength pin's ceiling re-derives to the
  substrate pass's own curve (the timed wall now carries the pass's own
  construction; the bound 5 s at 8000 loops — a rescan slip still
  breaches), and the two 20000-arm stack-safety pins re-pin to the
  constraint that actually binds their shapes
  (`substrate-locals-ceiling` — the elision's adoption gate; the raise
  moved the valve from the size gate to the ceiling the adoption
  refuses at).
- **The evidence.** The A/B record
  (`lab/results/capsmooth-ab-2026-12-31.json`) holds both faces'
  ladders: the gated layer reads 2.23x per 2x body on the raised face
  (10k -> 20k arms, min-of-6 interleaved) where the before face read
  0.025x — the cliff, a 220k body compiling FASTER than the 110k body
  beside it — with the ungated faces' own per-2x the control
  (constprop 1.8-1.9x, vectorize 1.8-2.0x, emit 1.6x), and the
  under-cap rungs' wasm byte-identical across the faces. The
  differential (`lab/results/capsmooth-diff-before2.json` and
  `capsmooth-diff-after2.json` — one std tree, two compiler faces; the
  earlier `before` take rode the pre-mathtwins std and stays as the
  historical reading, its one cross-take stdout line isolated to the
  std tree by the old-compiler dist reproducing the raised face's
  output byte-identical on the merged std) holds the observable face:
  the corpus plus the match rungs, every program deterministic on its
  own face, zero drift across the raise (exit status, stdout sha,
  stderr sha, trap class, live-object counts) — including the
  match-20000 rung whose optimization face the raise changed.

## The per-pass table

Generated from the source: `tools/per-pass-table.mjs` reads the oir
directory listing (`packages/compiler/src/oir/`), each module's own
header block, the pipeline wiring (`packages/compiler/src/pipeline.ts`'s
value imports and the descriptors' step sites), and the record's
decision-4 step list — the mapping the generator encodes, never a
hand-listed row — and renders this section;
`tools/per-pass-table.test.mjs` re-renders it and holds these bytes to
the sources. The module set is the listing itself: a file deleted from
`src/oir/` drops its row on the next render, a file added joins one,
and a renamed entry re-names its row — re-render with `node
tools/per-pass-table.mjs` (`--check` verifies without writing) and
commit the result; the pin reds until then.

The columns: the pass is the module's entry function — the descriptor
that wires it named beside it when the registry carries one; a module
the registry does not wire names the function its consumers call at
the walked-function boundary, the bail-path adjacency breaking a tie
(the decline path is the driver's own census count site — Decision 7
retired the treatments that once lived on it). The home is the
file. The role is the header block's own first sentence. The owner is
the record — the decision or the decision-4 step that owns the
module's laws — taken from the generator's encoded step list and
agreed by the module's own header citation where its header states
one. The status is one word for every row, on purpose: decision 6
left the substrate as the pipeline's only engine, and decision 7
retired the last second engine — the per-function MIR treatments —
so every module reads substrate, and `--opt none` runs no optimizing
pass for any row to claim.

| pass | home | role (the file's header) | owner (the record) | status |
| --- | --- | --- | --- | --- |
| `lowerToOir` | packages/compiler/src/oir/form.ts | The optimization IR: structured SSA with explicit block arguments, built one MIR function body at a time (spec/internals/optimization-ir.md, decisions 1 and 2). | decisions 1 and 2 — the structured-SSA form | substrate |
| `loopTreeOf` | packages/compiler/src/oir/looptree.ts | The loop tree over the structured-SSA form: one query object per converted function answering the loop-shape questions the dataflow passes read — which loop a header names, where its exits, latches and breaks are, which values the loop carries (the header's block arguments — the inductions and accumulators), and how the loops nest. | decision 1 — the loop tree | substrate |
| `legalizeOir` | packages/compiler/src/oir/legalize.ts | The optimization IR's materialization: SSA blocks back to the structured MIR the existing emitter spells (spec/internals/optimization-ir.md, decision 2). | decision 2 — the materialization to MIR | substrate |
| `borrow-sandwich` (`elideBorrowSandwiches`) | packages/compiler/src/oir/borrow.ts | The RC-traffic elisions over the post-insert IR — the pass family beside the facts layer (decision 3's declared analyses are these passes' summaries): the borrow-sandwich, indexed-element and read-only call/parameter rewrites that delete the `dup`/`drop` pairs rc-insert's owned ABI adds where the reads never need them. | decision 3 — the declared analyses (the RC elisions riding them) | substrate |
| `element-get-borrow` (`elideIndexedElementRetains`) | packages/compiler/src/oir/borrow.ts | The RC-traffic elisions over the post-insert IR — the pass family beside the facts layer (decision 3's declared analyses are these passes' summaries): the borrow-sandwich, indexed-element and read-only call/parameter rewrites that delete the `dup`/`drop` pairs rc-insert's owned ABI adds where the reads never need them. | decision 3 — the declared analyses (the RC elisions riding them) | substrate |
| `read-only-call` (`elideReadOnlyCallRetains`) | packages/compiler/src/oir/borrow.ts | The RC-traffic elisions over the post-insert IR — the pass family beside the facts layer (decision 3's declared analyses are these passes' summaries): the borrow-sandwich, indexed-element and read-only call/parameter rewrites that delete the `dup`/`drop` pairs rc-insert's owned ABI adds where the reads never need them. | decision 3 — the declared analyses (the RC elisions riding them) | substrate |
| `read-only-params` (`elideReadOnlyParamRetains`) | packages/compiler/src/oir/borrow.ts | The RC-traffic elisions over the post-insert IR — the pass family beside the facts layer (decision 3's declared analyses are these passes' summaries): the borrow-sandwich, indexed-element and read-only call/parameter rewrites that delete the `dup`/`drop` pairs rc-insert's owned ABI adds where the reads never need them. | decision 3 — the declared analyses (the RC elisions riding them) | substrate |
| `oirFacts` | packages/compiler/src/oir/facts.ts | The facts layer: the cross-pass facts computed ONCE over the structured-SSA substrate, behind one query interface every pass reads (numeric-surface.md §4, "The compiler's facts"). | decision 3 — the declared analyses | substrate |
| `countBodyInstrs` | packages/compiler/src/oir/cap.ts | The substrate's per-function size budget: ONE constant and ONE capped counter for every gate that declines the structured-SSA conversion for an oversized body — the facts layer's substrate gate (facts.ts's buildSubstrate, which oir-bounds reads through formDeclineOf) and the three per-pass pre-gates (hoist, strength, unroll) that decline before building their own form. | decision 8 — the substrate's per-function budget at the measured-linear range's edge | substrate |
| `oir-constprop` (`oirConstprop`) | packages/compiler/src/oir/constprop.ts | The optimization IR's step-2 pass driver: constant propagation + GVN over the SSA form, per function, with the all-or-nothing bail (spec/internals/optimization-ir.md, decision 4, step 2). | decision 4, step 2 — constant propagation and GVN (the step's driver) | substrate |
| `foldAndGvn` | packages/compiler/src/oir/fold.ts | The optimization IR's declared-law value rewrites: constant folding and global value numbering over the SSA form (form.ts). | decision 4, step 2 — constant propagation and GVN (the step's rewrite) | substrate |
| `oir-bounds` (`oirBoundsElision`) | packages/compiler/src/oir/bounds.ts | Bounds and range elision over the structured-SSA form — the pipeline's only bounds step (spec/internals/optimization-ir.md, decision 4, step 3). | decision 4, step 3 — bounds and range elision (the step's driver) | substrate |
| `oir-hoist` (`oirHoistInvariantAccess`) | packages/compiler/src/oir/hoist.ts | The optimization IR's hoist pass: loop-invariant header-word hoisting, its PROOF on the structured-SSA form, its application on the MIR body (spec/internals/optimization-ir.md, decision 4, step 4). | decision 4, step 4 — LICM / hoisting (the step's driver) | substrate |
| `oir-strength` (`oirReduceInductionAddresses`) | packages/compiler/src/oir/strength.ts | The optimization IR's strength pass: induction-variable strength reduction, its PROOF on the structured-SSA form, its application on the MIR body (spec/internals/optimization-ir.md, decision 4, step 5). | decision 4, step 5 — strength reduction (the step's driver) | substrate |
| `oir-lcgunroll` (`oirLcgUnrollLoops`) | packages/compiler/src/oir/unroll.ts | The optimization IR's unroll pass: the counting-loop 2x/full unroll and the loop-carried recurrence (LCG) rewrite beside it, their PROOF on the structured-SSA form, their application on the MIR body (spec/internals/optimization-ir.md, decision 4, step 6). | decision 4, step 6 — unrolling (the step's driver) | substrate |
| `oir-unroll` (`oirCountingUnrollLoops`) | packages/compiler/src/oir/unroll.ts | The optimization IR's unroll pass: the counting-loop 2x/full unroll and the loop-carried recurrence (LCG) rewrite beside it, their PROOF on the structured-SSA form, their application on the MIR body (spec/internals/optimization-ir.md, decision 4, step 6). | decision 4, step 6 — unrolling (the step's driver) | substrate |
| `oir-vectorize` (`vectorizeOnOir`) | packages/compiler/src/oir/vec.ts | The element-wise loop vectorizer on the structured-SSA substrate — the pipeline's only vectorizer (spec/internals/optimization-ir.md, decision 4, step 7). | decision 4, step 7 — SIMD vectorization (the step's driver) | substrate |
| `newTempLocal` | packages/compiler/src/oir/veclanes.ts | The vectorizer's shared lane vocabulary — the op tables, the flavor/carrier classifiers, the budgets and the window-call spellings the substrate vectorizer (`oir/vec.ts`) reads. | decision 4, step 7 — SIMD vectorization (the step's shared lane vocabulary) | substrate |

## Status

Accepted for the 0.1.x development cycle under the owner's 2026-12-28
decision above; amended 2026-12-29 by Decision 6 — the optimizer moved
whole, and the substrate is the pipeline — and 2026-12-31 by Decision 7
— the fallback retirement: one path per pass. The standing state:

- **The substrate is the pipeline; there is no engine axis.** The
  optimizing levels run the substrate's seven loop-pass drivers
  (`oir-constprop`, `oir-bounds`, `oir-lcgunroll`, `oir-vectorize`,
  `oir-unroll`, `oir-hoist`, `oir-strength`); the seven legacy pass
  files are deleted from `src/`, and Decision 7 deleted the mir*
  treatments that first carried them — there is no second pipeline
  anywhere. The slots and the order are the legacy pipeline's:
  `oir-lcgunroll` judges at the growth window's first rewrite, before
  the unswitch and the vectorizer, and `oir-unroll` runs after the
  vectorizer — each judging only its own shape (the order the
  unroll-slot pins hold). `optPipeline`, its override-bag entry and its
  `"oir"` value are gone from `CompileOptions` and `ProjectOptions` —
  never a CLI flag, a manifest key or an environment variable, and the
  pins refuse each spelling (`packages/compiler/test/oir-flip.test.ts`,
  `packages/cli/test/cli-negative.test.mjs`'s flip describe). `--opt
  none` never changed: it remains the lowering-plus-RC scalar oracle.
- **The substrate converts every function.** The loop surface is in:
  `while` builds the loop tree and the block arguments over loop-bearing
  bodies, `switch` models as the multi-way branch, the
  break/continue/leave edges and the loop-carried borrowed receivers
  convert, and no function declines for a loop — the pass-level loop
  decline and the loop bail shapes are gone. The conversion's
  materialization laws, each pinned by the construction's own tests:
  the value-struct `mut self` writeback channel converts (the emitter
  reads the self row off the local table at every return site, so the
  channel lives outside the body and the construction materializes
  every group-row store verbatim); a plain scalar row's read with no
  incoming definition is the wasm local's zero-init read (the labeled
  break/continue flag's `flag != 0` test before the flag's first store
  relies on exactly that), modeled as an undefined value node the fold
  and the GVN never assume, with every dissolved write to such a slot
  re-materialized at its position (the cell fixup — the row the
  synthesized reads spell must hold what the original stores put
  there); the dead tail after a fully diverged construct (the total
  match's residual drop/return spelling) synthesizes its reads instead
  of refusing; a join whose slot is not uniform across the incoming
  paths leaves the ROW-CELL mark in the join's env when the fork base
  held the row (the continuation's reads re-derive the row itself — the
  zero-init read for a scalar row, the row read for a heap or group row:
  the materialized instruction spells the row, which holds the writing
  paths' stores and nothing on the paths that never wrote it — exactly
  the MIR semantics, the post-RC bodies' release-drop reads after a
  partial-move join included), because keeping the present edge's
  value bound the continuation's reads — and so the fold — to a value
  the missing path never holds (a row the fork base never held — an
  arm-local temp the other edges never saw — stays refused at a value
  read: no path wrote it on the way in). The whole-row release family
  reads past both the missing and the consumed state where the runtime
  defines the read: a `drop` of a consumed row releases the zeroed cell
  the move-out law left (a join whose every incoming path consumed the
  row rides the delete marker out, and the release re-derives the null
  cell), and the guarded `dropGuarded` — the null-safe release form,
  whose tag guard is its own init check — admits every state (live,
  consumed, never-written) at the same null face. The materializer answers the same
  law from its side: every invented carrier of a heap or group row gets
  its function-entry or loop-body homing declare (the group row's
  missing declare was the residue's first bail class — the declared row
  is what makes the re-conversion's one-edge write join as a block
  argument), and every hand-off of a multi-carry heap row spells a dup
  first (a heap `storeLocal` is a move; two moves of one row left the
  second reading a consumed row). The bail census the pipeline tallies
  reads zero over the repo's whole corpus — every example, every
  manifest project, every example-test suite, every measurement kernel,
  at the default level (`lab/bail-census.mjs`,
  `lab/results/bail-census-2026-12-30.json`, re-read zero with the
  fallback gone in `lab/results/bail-census-2026-12-31.json`; the
  guarded-inline lever's post-RC spellings — the writeback reassignment
  frame-end drops and the guarded lifecycle ops the walk then modeled —
  re-read zero in `lab/results/bail-census-2027-01-01-oirhoist.json`
  after the wave's `read-undefined x22` and `unmodeled-kind:dupGuarded
  x18` declines cured) — and the
  lawful function-level shapes remain the bail paths' only callers (the
  guarded-defer replays ride the unwind build; an extern is skipped,
  never bailed; the size cap and the locals ceiling keep their gates).
  Since Decision 7 a bail's whole treatment is the decline itself: the
  original body kept, the reason counted.
- **The construction's round-trip law is idempotent.** `legalize` is
  `lower`'s inverse plus the rewrites, and a twice-converted body
  answers as the once-converted one. Three construction laws carry it
  (spelled in `oir/form.ts` + `oir/legalize.ts`, pinned by
  `packages/compiler/test/oir-constprop.test.ts`'s twice-converted
  describe, each reduced witness verified red against the pre-cure
  build): the zero-init hand-off — an `undef` edge store spells the row
  copy when the value carries the `zeroInit` mark only the zero-init
  synthesis sets (the declared-uninitialized slot's declares leave it
  off), edge stores and brk spills alike; the read-synthesis law keys
  on the CURRENT BLOCK's structural reachability, never a walk-wide
  flag — the entry starts reachable, an edge from a reachable block
  marks the successor, and the dead tail after a fully diverged
  construct synthesizes because its block has no reachable inflow,
  while a scope's live continuation after a live body's leave reads
  defined values; and a live read of a declared-uninitialized SCALAR
  row is the zero-init read (the wasm-local law: the declare
  materializes nothing and the row holds the zero until a store writes
  it), while a heap or group row's read before any write still refuses
  (decision 1's bail law). The construction idempotence pin drives the
  substrate pass twice over one module and holds the answer to the
  once-driven one, RC balance included, over a slice of loop-carried,
  break-routing, switch-join, scope and heap-carrier shapes.
- **The facts layer is landed.** `src/oir/facts.ts` computes the
  declared analyses once per function behind one query interface — the
  callee summaries (`paramWrites`, `paramBorrowable`), the call-free
  regions, the alias facts, the contiguity shapes, the ranges and the
  dominating-condition length relations — and the moved passes read the
  queries instead of re-deriving per-shape recognizers. The four
  `rcborrow` escape summaries are replaced by it (the two read-only
  rewrites read `paramBorrowable` and `paramDropsOf` through the
  analysis cache), and the bounds pass reads the identity bridge and
  the ranges on the facts interface.
- **The moved passes' own laws ride the substrate.** The fold-and-GVN
  engine carries the moved constprop's own laws — the bounded orphan
  cleanup, the agreeing-join merge (a block argument whose every
  incoming edge hands the same constant folds as that constant; a
  spill-carried argument never does — the brk routing writes the row
  after the hands), and the step-spell law's hand-off protection — all
  gated by the differential sweep. The vectorizer plans each candidate
  on the form: the counting law from the loop tree (one carried
  induction stepped +1, a constant seed, the bound stable by
  dominance), the unit-stride law from the def-use graph, the
  dependence law over (write, op) pairs through may-alias receivers
  (distance 0 same-phase, distance a step multiple aligned by one
  runtime conjunct, store-store pairs included — the pair class the
  legacy alignment law did not state), the range law as per-receiver
  hoisted conjuncts — one conjunct per distinct chain on one receiver
  (`a[i*n+t]` beside `a[j*n+t]`) — and the computed base admitted as a
  write-once pure i32 chain whose leaves are loop-stable, hoisted into
  one fresh prelude temp per distinct chain, with the induction-bound
  store-free reduction firing over it. The fixed-array frame-slot
  dispatch windows (the counter-indexed member switch) fire whole. The
  emission spells the same hand-written std/simd MIR shapes into the
  same pre-insert slot — exactly one vectorizer per function — and the
  lane vocabulary, the reason texts and the remark surface live in the
  vectorizer's own module (`src/oir/veclanes.ts`, Decision 7's move),
  read by export, never copied. Pinned by
  `packages/compiler/test/oir-vec.test.ts` (the induction-bound
  reduction suite: the width-2 `f64x2_mul` reduce over two computed
  bases, the bit-identity sweep at 11 sizes, the staying refusal, the
  frame-slot windows).
- **The differential gate rides the recorded legacy-oracle face.** With
  the legacy pass files gone there is no live second engine to compile
  against, so the gate's comparison target is the baseline the last
  green pre-flip sweep recorded
  (`lab/results/oir-baseline-2026-12-29.json`: stdout/stderr digests,
  exit status, trap shape, `__rho_live_objects`, module hashes, the
  wasmtime leg where both engines agreed on every row). The
  recorded-face gate (`tools/oir-parity.mjs --vs-baseline`) holds every
  observable output of the whole corpus at every opt level on both SIMD
  axes to those digests; the none level's module hash is pinned exactly
  under the normalized display-path law (no optimizing pass runs there
  on either side of the record; the digest rides the masked bytes the
  law above defines, so the pin is byte-exact without pinning the
  checkout's layout). The
  pre-flip green sweep ran 1044 comparisons with 0 divergences and 0
  census reds (`lab/results/oir-parity-2026-12-29-cure.json`); the
  flip's own sweep and the standing recheck read green beside it
  (`lab/results/oir-parity-2026-12-29-flip-vs-baseline.json`,
  `lab/results/oir-parity-2026-12-29-recheck.json`), and the baseline
  is re-taken whenever legitimate optimizer changes move the
  recorded face (the writer's `--baseline-out` mode refuses a red
  run and records the normalized hashes; the current record is
  `lab/results/oir-baseline-2027-01-01-guardedface.json`, re-taken
  after the lowering-level cures that landed since the predecessor
  re-record — the f32 guarded-slot width cure's i64-class word, the
  rc/lower epilogue drop spell, the ndarray pin waves' suite
  re-spells — moved the none-level module hash on the guarded f32
  rows while every behavioral row held green on the stale face
  (`lab/results/oir-parity-2027-01-01-staleface.json`: 2262
  comparisons, 0 behavioral divergences, 45 none-level hash moves x
  both SIMD axes); the predecessor record
  `lab/results/oir-baseline-2027-01-01.json` — itself taken after the
  guarded-inline-enum wave's byte-moving commits re-spelled every
  compilable module's bytes and the construction walk learned the
  wave's guarded release shapes (the loop-fresh rows' maybe-unwritten
  releases and the tag-guarded bump kinds) — carries the supersededBy
  header, and a face whose hash column
  predates the normalized law migrates once through
  `tools/oir-parity-hashmigrate.mjs`). The census
  is a gate of its own: the sweep's `census-red`
  verdict fails the gate on a decline of any spelling over the whole
  corpus at every opt level and SIMD axis — the comparison reads the
  compile's whole per-pass `bailCensus` — and the compiler suite's
  conversion census (`packages/compiler/test/bail-census.test.ts`)
  holds the zero-decline law over the previously-bailing shapes — a
  new decline cannot hide inside an already-pinned reason. The gate tests
  itself two ways: `tools/oir-parity.test.mjs`'s planted-regression
  describe corrupts each recorded observable in turn — the stdout
  digest, the exit status, the exit leak count, the none-level module
  hash — and holds the same comparison path the gate runs to answer
  `divergence` with that kind; and its planted-pass describe plants a
  real mis-fold into a moved pass's registry entry (the constprop/GVN
  driver's `run`: every i32 `add` in the pass's window re-spells to
  `sub` after the pass's own work) and compiles a corpus slice through
  the sabotaged pipeline against the untouched recorded face — the
  verdict answers `divergence`, and the restored pass rides green
  again. A regression inside a substrate pass cannot ride through the
  differential as ok.
- **The recorded face is one re-record behind the tree, and the gap
  reads at the face seam, not the compiler seam.** The whole-matrix
  sweep on the tree reds 137 none-level byte rows
  (`lab/results/oir-parity-2026-12-31-fullmatrix.json`: 1092
  comparisons = 546 program-level corpus entries — every program at
  every opt level — x both SIMD axes, 0 compile errors, 0 census
  reds) with ZERO behavior
  drift — every stdout/stderr digest, exit status, trap shape,
  `__rho_live_objects` count and wasmtime face on all 1092 comparisons
  equals the recorded oracle's. The two-compiler attribution answers
  for every red row (`lab/results/oir-nonebytes-sourcedelta-2026-12-31.json`):
  source-moved 137, compiler-moved 0 — the face's hash column was
  re-derived on the pathnorm lane's tree and predates three
  value-preserving source re-spell waves master absorbed afterwards
  (the kernels bytes/cmath swizzle cure, the std dogfood re-spells,
  dogfood2's ndarray/tensors re-spells), and the attribution's
  five-case reverse matrix reproduces the recorded hashes digit for
  digit, which is what proves the reconstruction exact. The corpus
  then moved under the face again: the fft-spectrum adoption's two
  programs are 12 rows the face does not carry (every opt level on
  both SIMD axes for `examples/fft-spectrum.rho` and
  `tests/examples/fft-spectrum.test.rho`) — the gate's coverage pin
  reds naming them and a sweep on today's tree answers those rows
  `baseline-miss`. The cure is the re-record law's own answer: one
  `--baseline-out` re-record on the current tree (refusing a red run).
  The hash-column migration alone cannot serve — it patches only the
  rows the face already carries, and a corpus that grew needs its
  missing rows recorded beside the change (the baseline-miss verdict's
  own law). That re-record landed: the corpuswiden wave re-took the
  face with the grown corpus and the sweep reads green against it
  (`lab/results/oir-parity-2027-01-01-rerecord.json`: 2262
  comparisons, 0 divergences, 0 census reds, 0 compile errors,
  0 baseline misses — every opt level, both SIMD axes, both engines).
  The law then caught the next wave the same way: the lowering-level
  cures that landed after that recording moved the none-level hash on
  the guarded f32 rows with every behavioral row green
  (`lab/results/oir-parity-2027-01-01-staleface.json`), and the face
  re-recorded beside them
  (`lab/results/oir-baseline-2027-01-01-guardedface.json`). A gate red
  reads the face seam first — the tree's optimizer itself shows zero
  behavior drift over the whole corpus at every opt level on both SIMD
  axes under both engines — and a face re-record beside a green
  behavioral sweep is the standing cure.
- **The compile-time margin is stated off the recorded retakes, by the
  records' own fields.** The standing number is the 2026-12-29
  retakes': `compile_ab.wholeCorpusRatio` reads 1.5183
  (`lab/results/oir-parity-2026-12-29-flip-gate.json`), 1.5990
  (`lab/results/oir-parity-2026-12-29-flip-vs-baseline.json`) and
  1.6072 (`lab/results/oir-parity-2026-12-29-cure.json`); the
  per-program worst, `compile_ab.worst.ratio`, reads 2.5419, 2.4731
  and 2.6663 on the same three records. The margin those numbers
  state — within **1.61x** whole-corpus and **2.67x** on the
  per-program worst of the recorded legacy oracle's — is the
  acceptance line, and every one of the three records' `machine`
  blocks names its load (loadavg 6.3-11.7 on 12 cpus, all loaded
  windows; the worst program's legacy wall is an 8 ms compile in the
  flip-vs-baseline record, 320-334 ms in the other two). Every sweep
  after those — `lab/results/oir-parity-2026-12-30-pathnorm.json`,
  `lab/results/oir-parity-2026-12-30-wave.json`,
  `lab/results/oir-parity-2026-12-31-fullmatrix.json` — answers its
  `compile_ab` leg "the recorded legacy walls' path is missing — no
  margin stated": the current face names no legacy-walls A/B record,
  so no newer margin exists to cite and the quiet-window retake that
  would re-state the line stays open. The margin is a record citation,
  never a new measurement; a future re-record that names its A/B
  record re-states the number off the same fields.
- **The residue the records name.** The legacy pass suites'
  IR-fingerprint pins (~32 across the six moved files' surfaces) name
  shapes the substrate proves differently or does not yet prove; they
  failed IDENTICALLY under the substrate engine (37 of the 179
  fingerprint tests, measured by inverting the engine gates on a
  throwaway copy), so the residue predates the default flip — the port
  slices gated those suites on the legacy engine and the differential
  gate (behavior) never reads IR shapes. The pins are re-pointed at
  the substrate's own proofs now, and the suites hold them green: the
  named classes are lawful refusals the pins state as such — the
  rename gate refuses the compound `&&`/`||` condition spines and the
  affine-offset spellings and the sites keep their checks
  (`bounds.test.ts`'s compound-spine and affine-offset describes), the
  snapshotted-length bound keeps its check with the register riding
  the checked get, and the scan loops' conditions refuse the reducer's
  condition law (`strength.test.ts`). The named classes: the
  snapshotted-length `while` bound (`let n = a.len(); while i < n`),
  `Bytes` write renames, compound conditions (`&&`/`||` spines over
  reads), the build-law voiding edges (a foreign call, an alias parked
  in a multi-write local, a second build loop), affine-offset details;
  the downstream strength/unroll pins ride these (the register claims
  sites the bounds pass did not elide, pinned as the kept checks they
  are). The two measured size pins hold the substrate's own spelling:
  `const-use.test.ts` pins 6143 for the luma-fill push probe and 5928
  for the set-fill probe, every move named in the file's ledger
  comments (6155 -> 6191 under the grow-to-class cap fill, then 6161
  under the substrate's legalized loop spelling and 6143 under the
  disposal walk's dense jump table; 5834 -> 5974 under the substrate's
  set-fill spelling, then 5956 under the same jump-table cure and 5928
  under the escape pass's carrier hand-off chain). The pins' value and
  refusal neighbors pass and the differential gate holds the
  observable face corpus-wide, so every delta along the way was size,
  never behavior. The measured
  run-cost of the biggest named miss: the snapshot-bound loop answers
  ~1.28x the recorded legacy pipeline's at best-of-interleaved-rounds
  (the len-bound and param-bound shapes hold at ~1.03-1.04x). Where the
  substrate refuses a site the recorded legacy face refused, its proof
  runs the other way — the substrate renames sites legacy kept (the
  pop-gap shape) — and the compiled program still traps exactly as the
  checked spelling does (the differential held this over the corpus);
  whether the emit seam or the facts law is the load-bearing guard
  there is open with the residue. The three abstraction taxes' shapes
  re-measured on the flipped tree against the pre-flip tree hold within
  run-to-run noise (best-of-5, minimum across interleaved rounds,
  65536-element f32 loops): the field-path access 1.02x, the
  parameter-bound loop 1.04x, the length-bound loop 1.03x. The
  trait-method shape measures on the standing reference record
  (`lab/results/abstraction-taxes.json`, taken as shipped, every shape
  beside its JS twin): the exact reference spelling — `d.load(a, i)` /
  `d.store(a, i, v)` through the monomorphized impl against inline
  indexing, arrays bound to locals on both sides, 65536-element f32
  loops, best-of-11 calibration-gated interleaved rounds on V8,
  clocked spawns under wasmtime, equal checksums, live 0 at exit —
  reads 0.9941 V8 / 1.0013 wasmtime against its direct twin, and the
  record's whole surface answers at that parity (field-path 1.0077
  read-write and 0.9893 read-only, parameter-bound 1.0643 on V8;
  0.9347-1.0497 across the families under wasmtime): the motivating
  reading's 10.1x trait-call tax no longer reads anywhere on the
  shipped tree.
- **The deep-match leg's compile-time memory wall is cured, in named
  slices.** The substrate holds a function's form, MIR body and
  legalized output together through its pass, so a body whose
  legalization is huge costs the whole span of it — compiling the soak
  shape (the 20000-arm match in a counting loop) first SIGABRT'd at
  4.5 GiB against the recorded legacy face's 460 MiB — and the wall
  came off one cure at a time, each with its measurement. The GVN's
  per-commons replacement walk was the first named owner and the use
  index cured it: form.ts's incremental `OirUseIndex` (the use record
  list riding each value) and the keyed-stack scope lookup made the
  fold-and-GVN linear in the arm count — the 20000-arm compile fell
  from 764 s to 2.94 s at a 1.36 GiB peak, the differential sweep
  reading 201 programs with 0 divergences. The memory wall behind it
  was the construction's seal, re-recording ENV_DELETED markers for
  fork-absent dead slots — resolved chunks that grew with the arm
  position and rode every later join's delta (the profile exonerated
  the fold/GVN, self 0.1%, and named the seal path); the cure drops
  the base-absent markers, byte-identical in behavior, and the file
  reads 9/9 at 11.5 s / 1398 MiB where the uncured tree OOM'd at
  8865 MiB after 69 s (`lab/results/soakmem-seal-markers.json` — the
  diagnosis, the profile naming the owner and the before/after). The
  third slice was the legalizer's move-repair walk, which carried one
  consumed state per arm and never retired it — every join's state
  union carried the whole accumulated history, O(arms²) merges on a
  deep match chain — cured by the walk's own size gate (Decision 8's
  second constant, `legalize.ts`'s REPAIR_INSTR_CAP on the
  MATERIALIZED body: a balance-clean body loses nothing, a real second
  read refuses at the balance verifier exactly as every pre-repair
  tree spelled), and the wide string-match chain's compile OOM cured
  beside it — the temp pool's mint handed heap-typed temps reusable
  scalar rows (255 arms crossed 10.5 GiB); the mint reads the prim
  table's heap flag with scalar pooling untouched and the repair's
  chain union dedupes by site identity (255 arms 248 MiB, 5000 arms
  compile whole, behavior parity with live 0 both sides —
  `lab/results/memfoot-matchchain-ab-2026-12-31.json`). The two
  20000-arm rename pins sit at the decline face now: the
  ~220k-instruction bodies refuse at the constraint that binds them
  (the substrate-locals-ceiling adoption gate, the decline named in
  the bail census) and the elision-at-depth proof rides the 7000-arm
  pin the substrate constructs. The soak leg (`pnpm test:soak`, the
  only suite that runs `stack-safety.test.ts`) reads 9/9 green —
  re-taken twice on the moved substrate, exit 0, peak 1555.0 MiB
  process at the standing default 2048/4096 runner name, no bump
  (`lab/results/memfoot-face-ssaresid-2026-12-31.json`'s
  soakLegRetake); `locals-ceiling.test.ts` keeps its three pins green
  under the 8192 MiB V8 heap name it has always named.
- **The acceptance lines.** The census line, the surface pins and the
  per-pass table hold — Decision 6 is their citation; the differential
  gate holds over the whole corpus against the CURRENT recorded face —
  the rerecord's green sweep closed the coverage and none-level gap the
  bullet above carried (`lab/results/oir-parity-2027-01-01-rerecord.json`)
  and the guardedface re-record answered the next staleness wave the
  same law names (`lab/results/oir-parity-2027-01-01-staleface.json`
  is the finding, `lab/results/oir-baseline-2027-01-01-guardedface.json`
  the face, `lab/results/oir-parity-2027-01-01-guardedface.json` the
  green sweep against it); the
  full-suite line holds on the re-pointed fingerprint pins
  and the cured soak leg (the two bullets above are their record); the
  compile-margin line is stated under a named load with the quiet
  window's re-read open. The re-pointing landed — the pins hold the
  substrate's lawful refusals, the size deltas named in the residue
  bullet — and lifting the remaining classes stays the facts layer's
  own substrate work; the deep-match soak wall is cured with its
  slices' records cited.
