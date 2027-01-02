# The compiler pipeline

How a program becomes a module: the passes in order, what the emitter
includes, and the analyses the emitter's loops run — constant folding and
propagation, the trait-object representation, and tail-recursion
elimination. These are contributor-facing laws: the language rules they
serve live in `spec/reference/`, and the diagnostic registry they report
through is `spec/internals/diagnostics.md`.

```text
Source (.rho)  — one file, or a project: the root plus every imported file
  -> Lexer (tokens + spans, comments kept for the formatter)
  -> Parser (AST with error recovery)
  -> Project driver (resolve imports, route dependency imports, detect cycles, flatten modules into one AST)
  -> Type Checker & Exhaustiveness Checker
  -> Lowering to Mid-level IR
  -> Tail-Recursion Pass (self and mutual tail calls -> loops)
  -> User-Function Inlining (small callees splice into their callers)
  -> Constant Folding + Global Value Numbering (the substrate step; a
     bailed function keeps its original body and the census names the
     reason)
  -> Bounds-Check Elision, then the loop passes (bulk fill/copy, fill
     pre-sizing, LCG-group and 2x unrolling, access hoisting, address
     strength reduction, temp coalescing)
  -> Escape Promotion (non-escaping struct constructors dissolve into
     frame slots — spec/internals/memory.md)
  -> RC Insertion Pass (dup/drop) + IR Balance Verifier
  -> Wasm Binary Emitter (.wasm)
```

The emitted module carries only the runtime it uses. The emitter starts from
what the lowered IR directly references (allocations, drops, the collection and
text helpers a call site needs), pulls in helper dependencies transitively, and
re-scans every included body at emit time so a drift can only fail the compile,
never emit a dangling call. The same reachability walk covers user functions:
a function nothing reachable calls — and closures whose creating code is
unreachable — never reach the function or code sections, and the indirect-call
table keeps only the slots reachable code can still name. A hello-world is
~2.5 KB and a numeric kernel can be a few hundred bytes no matter how many
unused helpers the source defines; every module exports `__rho_live_objects`, and a
default build imports nothing at all in the `rho` namespace (the opt-in `rho.oom`
hook is the sole exception, the module
boundary (`spec/internals/abi.md`).

## The pass registry: owner and status

Every optimizing pass is one entry in the pipeline's descriptor registry
(`packages/compiler/src/pipeline.ts`'s `PIPELINE_PASSES` — the traces,
dumps and remarks key on its stable names), and the differential gate
(`tools/oir-parity.mjs`) compiles the whole corpus through the ONE
pipeline at every opt level, SIMD on and off, holding every pass to the
RECORDED oracle face — the observable outputs recorded in
`lab/results/oir-baseline-2027-01-02-firwall.json` (the current record;
a predecessor face a legitimate change moved carries the supersededBy
header naming its successor), re-taken whenever legitimate optimizer
changes move the recorded face (the optimization record's amendment
names the re-record law): stdout and stderr
bytes, the exit status, trap parity (a run that traps traps exactly where
the recorded oracle trapped, with the pre-trap stdout agreeing bit for
bit), `__rho_live_objects()` = 0 at every clean exit, and the printed
float bit patterns (NaN payloads and `-0.0` included). `--opt none`
remains the live scalar oracle in the older sense: at the none level no
optimizing pass runs on either side of the record, so the none bytes must
equal the recorded module exactly. The table below publishes each pass's
owner — the record that states its laws — and its status; the pin
(`tools/pipeline-passes.test.mjs`) holds the table to the registry: every
descriptor appears exactly once, in registry order, with its phase and
dialect spelled true and its engines cell agreeing with the registry's
own inclusion gates (the vocabulary is the cell set below; a pass whose
prerequisites name the SIMD tier says so).

| pass | phase | dialect | engines | owner (the pass's laws live here) | status |
| --- | --- | --- | --- | --- | --- |
| canonical-thunks | boundary | any | flag-gated | this page — the boundary splices the emitter's reachability walk reads | landed (the canonical-ABI flag's thunks) |
| component-thunks | boundary | any | flag-gated | this page — the component boundary's thunks | landed (a component build only) |
| tailrec | pre-insert | pre-insert | flag-gated | §Tail-recursion elimination (self and mutual) | landed (the tail-call tier's switch; §Tail calls to the engine carries the return_call tier) |
| inline | pre-insert | pre-insert | both levels | this page — the small-callee splice; the abstraction-tax cure's records (`lab/results/taxes-cure2.json`) carry the monomorphized trait leaf's flat inline | landed; the leaf inline is the trait-call tax's cure, its switch default on |
| devirt | pre-insert | pre-insert | both levels | §Interprocedural devirtualization (the intramodule devirtualizer) | landed |
| devirt-inter | pre-insert | pre-insert | flag-gated | §Interprocedural devirtualization (the cross-module sweep) | landed (its switch default off — an explicit opt-in) |
| oir-constprop | pre-insert | pre-insert | both levels | `spec/internals/optimization-ir.md` Decision 4, step 2 (the compile-time A/B rides the recorded oracle face: `lab/results/oir-baseline-2027-01-02-firwall.json`) | the pipeline's constant folder and GVN; a bailed function keeps its original body — no second pipeline (Decision 7's fallback retirement) |
| oir-bounds | pre-insert | pre-insert | both levels | `spec/internals/optimization-ir.md` Decision 4, step 3 — the range/effect facts once, the one-time parameter-bound prelude preserving the first-trapping-site law, the corruption seam's mutation tests | the pipeline's bounds and range elision; the parameter-bound tax's cure rides it |
| bulkfill | pre-insert | pre-insert | both levels | the bulk fill rewrite (the fill shapes; §The pass widenings) | landed (the structured-SSA spelling beside the lowerer's form reverted; the pass itself stands) |
| bulkcopy | pre-insert | pre-insert | both levels | the bulk copy rewrite (the copy shapes) | landed |
| presize | pre-insert | pre-insert | both levels | §The pass widenings — the fill pre-sizing | landed |
| oir-lcgunroll | pre-insert | pre-insert | speed only | `spec/internals/optimization-ir.md` Decision 4, step 6 — the LCG-recurrence unroll's judgment on the form | the pipeline's LCG-recurrence unroll (the growth window's first rewrite, before the unswitch and the vectorizer) |
| unswitch | pre-insert | pre-insert | speed only | §The pass widenings — loop unswitching | landed |
| oir-vectorize | pre-insert | pre-insert | speed only (simd tier) | `spec/internals/optimization-ir.md` Decision 4, step 7 — legality from the declared analyses (dependence distance, alias, trip bounds, THE COMPUTED BASE's hoisted chains), the scalar fallback always emitted | the pipeline's vectorizer; the induction-bound store-free reduction fires on the substrate (over computed bases) |
| oir-unroll | pre-insert | pre-insert | both levels (size keeps the full-only face) | `spec/internals/optimization-ir.md` Decision 4, step 6 — trip counts from the range analysis on the loop tree | the pipeline's counting unroll (after the vectorizer — the slot order the unroll-slot pins hold); the 2x group stands down at size |
| escape | pre-insert | pre-insert | both levels | `spec/internals/memory.md` — escape promotion dissolves non-escaping struct constructors into frame slots | landed |
| rc-insert | insert | pre-insert | both levels | `spec/internals/memory.md` — the deterministic RC model, the strong and weak counts, the borrowed-receiver selection | landed |
| oir-hoist | post-insert | post-insert | both levels | `spec/internals/optimization-ir.md` Decision 4, step 4 — effect declarations in place of allow-lists, the alias fact on values | the pipeline's loop hoist |
| oir-strength | post-insert | post-insert | both levels | `spec/internals/optimization-ir.md` Decision 4, step 5 — induction variables as header block arguments, the frozen-value dataflow fact | the pipeline's address strength reduction |
| coalesce | post-insert | post-insert | both levels | this page — the temp coalescing diet | landed |
| borrow-sandwich | post-insert | post-insert | flag-gated | `spec/internals/memory.md` — the borrow-sandwich rewrite over post-insert IR | landed (its switch default off) |
| element-get-borrow | post-insert | post-insert | flag-gated | `spec/internals/memory.md` — the borrowed element get (the compound index form's borrowed sites) | landed (its switch default on where the shape qualifies) |
| read-only-call | post-insert | post-insert | flag-gated | `spec/internals/memory.md` — the read-only-parameter machinery, an unknown callback counting as a write | landed (its switch default on); the callee summary the abstraction cures read |
| read-only-params | post-insert | post-insert | flag-gated | `spec/internals/memory.md` — the write-once parameter summaries proved from the bodies they call | landed (its switch default on) |
| rc-verify | verify | any | both levels | `spec/internals/memory.md` — the IR balance checker (read-only; the analysis cache survives it) | landed |
| unwind-pads | compose | post-insert | flag-gated | `spec/internals/memory.md` §Unwinding traps — the `panic = "unwind"` build's landing pads | landed (an unwind build only) |

A renaming or a re-ownering edits this table beside the code in the same
commit; the pin reds on a registry entry the table has not met.

## The substrate pass table: the oir directory

Generated from the source: `tools/gen-pass-table.mjs` reads the pass registry
(`packages/compiler/src/pipeline.ts`), takes every descriptor whose work
calls into `packages/compiler/src/oir/`, reads each pass file's header
line, the facts layer's query vocabulary (`packages/compiler/src/oir/facts.ts`)
and the registry's own inclusion gates, and renders this section;
`tools/pass-table.test.mjs` re-renders it and holds these bytes to the
sources — a renamed pass, a moved file, a re-gated step, a consumed fact
or an edited header line reds here until the section is re-rendered with
`node tools/gen-pass-table.mjs` (`--check` verifies without writing).
The rows run in the registry's own order, and the order is the pipeline;
the step cell is that position, and a home file registering two passes
carries a row for each. The `reads facts` cell names the facts.ts queries
the pass file calls (the descriptor's declared analyses after them); the
status cell is the registry's own gate answer — the levels the pass runs
at, with the SIMD tier named where the descriptor's prerequisites require
it — and the bail law every row rides: every row's proof runs on the
structured-SSA form, and a function whose conversion bails keeps its
original body while the census names the reason — no second pipeline
(spec/internals/optimization-ir.md, Decision 7's fallback retirement).
`--opt none` remains the scalar oracle and runs no optimizing pass, so no
row claims it.

| step | pass | home file | reads facts (facts.ts) | what it does | status |
| --- | --- | --- | --- | --- | --- |
| 1 | `oir-constprop` | `packages/compiler/src/oir/constprop.ts` | — | The optimization IR's step-2 pass driver: constant propagation + GVN over the SSA form, per function, with the all-or-nothing bail (spec/internals/optimization-ir.md, decision 4, step 2). | runs at every optimizing level; a bail keeps the original body and the census names the reason |
| 2 | `oir-bounds` | `packages/compiler/src/oir/bounds.ts` | `paramWrites`, `paramValueRegionOf`, `mayAlias`, `rangeOf`, `inductionOf`, `lenRecvOf`, `lenEstablishedAt`, `boundedByLen`, `loopOf`, `formOf`, `formDeclineOf`, `oirFacts`; declared analyses: `bounds-facts`, `oir-facts` | Bounds and range elision over the structured-SSA form — the pipeline's only bounds step (spec/internals/optimization-ir.md, decision 4, step 3). | runs at every optimizing level; a bail keeps the original body and the census names the reason |
| 3 | `oir-lcgunroll` | `packages/compiler/src/oir/unroll.ts` | — | The optimization IR's unroll pass: the counting-loop 2x/full unroll and the loop-carried recurrence (LCG) rewrite beside it, their PROOF on the structured-SSA form, their application on the MIR body (spec/internals/optimization-ir.md, decision 4, step 6). | runs at the speed level; a bail keeps the original body and the census names the reason |
| 4 | `oir-vectorize` | `packages/compiler/src/oir/vec.ts` | `regionWalkBetween` | The element-wise loop vectorizer on the structured-SSA substrate — the pipeline's only vectorizer (spec/internals/optimization-ir.md, decision 4, step 7). | runs at the speed level on the SIMD tier; a bail keeps the original body and the census names the reason |
| 5 | `oir-unroll` | `packages/compiler/src/oir/unroll.ts` | — | The optimization IR's unroll pass: the counting-loop 2x/full unroll and the loop-carried recurrence (LCG) rewrite beside it, their PROOF on the structured-SSA form, their application on the MIR body (spec/internals/optimization-ir.md, decision 4, step 6). | runs at every optimizing level; a bail keeps the original body and the census names the reason |
| 6 | `oir-hoist` | `packages/compiler/src/oir/hoist.ts` | `paramWrites`, `mayAlias`, `oirFacts`; declared analyses: `user-fn-names` | The optimization IR's hoist pass: loop-invariant header-word hoisting, its PROOF on the structured-SSA form, its application on the MIR body (spec/internals/optimization-ir.md, decision 4, step 4). | runs at every optimizing level; a bail keeps the original body and the census names the reason |
| 7 | `oir-strength` | `packages/compiler/src/oir/strength.ts` | — | The optimization IR's strength pass: induction-variable strength reduction, its PROOF on the structured-SSA form, its application on the MIR body (spec/internals/optimization-ir.md, decision 4, step 5). | runs at every optimizing level; a bail keeps the original body and the census names the reason |
| 8 | `borrow-sandwich` | `packages/compiler/src/oir/borrow.ts` | `subListsOf`, `allLists`, `isControl`, `mentionsLocal`, `writesLocal`, `consumesLocal`, `allMentionsAreBorrow`, `paramBorrowable`, `paramDropsOf`, `oirFacts` | The RC-traffic elisions over the post-insert IR — the pass family beside the facts layer (decision 3's declared analyses are these passes' summaries): the borrow-sandwich, indexed-element and read-only call/parameter rewrites that delete the `dup`/`drop` pairs rc-insert's owned ABI adds where the reads never need them. | runs behind its switch; a bail keeps the original body and the census names the reason |
| 9 | `element-get-borrow` | `packages/compiler/src/oir/borrow.ts` | `subListsOf`, `allLists`, `isControl`, `mentionsLocal`, `writesLocal`, `consumesLocal`, `allMentionsAreBorrow`, `paramBorrowable`, `paramDropsOf`, `oirFacts` | The RC-traffic elisions over the post-insert IR — the pass family beside the facts layer (decision 3's declared analyses are these passes' summaries): the borrow-sandwich, indexed-element and read-only call/parameter rewrites that delete the `dup`/`drop` pairs rc-insert's owned ABI adds where the reads never need them. | runs behind its switch; a bail keeps the original body and the census names the reason |
| 10 | `read-only-call` | `packages/compiler/src/oir/borrow.ts` | `subListsOf`, `allLists`, `isControl`, `mentionsLocal`, `writesLocal`, `consumesLocal`, `allMentionsAreBorrow`, `paramBorrowable`, `paramDropsOf`, `oirFacts`; declared analyses: `oir-facts` | The RC-traffic elisions over the post-insert IR — the pass family beside the facts layer (decision 3's declared analyses are these passes' summaries): the borrow-sandwich, indexed-element and read-only call/parameter rewrites that delete the `dup`/`drop` pairs rc-insert's owned ABI adds where the reads never need them. | runs behind its switch; a bail keeps the original body and the census names the reason |
| 11 | `read-only-params` | `packages/compiler/src/oir/borrow.ts` | `subListsOf`, `allLists`, `isControl`, `mentionsLocal`, `writesLocal`, `consumesLocal`, `allMentionsAreBorrow`, `paramBorrowable`, `paramDropsOf`, `oirFacts`; declared analyses: `oir-facts` | The RC-traffic elisions over the post-insert IR — the pass family beside the facts layer (decision 3's declared analyses are these passes' summaries): the borrow-sandwich, indexed-element and read-only call/parameter rewrites that delete the `dup`/`drop` pairs rc-insert's owned ABI adds where the reads never need them. | runs behind its switch; a bail keeps the original body and the census names the reason |

## The optimization levels

`--opt none|size|speed` (`ProjectOptions.opt`; the default `speed`) picks
which passes the pipeline runs. The levels decide only that — a program's
observable result is identical at every level, and the corpus identity leg
(`tools/opt-levels.test.mjs`) holds the law on a fourteen-program sample:
stdout and exit bit-identical across `none`, `size` and `speed`. The level
is orthogonal to the debug/release profile (the build configuration),
which decides what the passes emit, never which of them run.

The passes' substrate architecture — the structured-SSA optimization IR
the dataflow passes run on, its declared laws, and the amendment law
that governs changes to it — is the optimizer's architecture decision
record, `spec/internals/optimization-ir.md`. This page states today's
pipeline; the record states the architecture's laws, and that it changes
only by amending the record with its own evidence.

- **`speed`** — every pass, byte for byte today's release pipeline. The
  explicit spelling compiles byte-identical to the flag's absence.
- **`size`** — the shrink passes keep running; the code-growth passes stand
  down (the LCG rewrite, the unswitch, the vectorizer, the counting-loop
  2x unroll) and the inline budgets halve (`inlineFunctions`'s
  `budgetScale`), so the module's bytes shrink or hold on the corpus leg.
  The counting unroll's slot still runs at the size level in its
  full-only face: the straight-line full unroll replaces the loop's
  scaffolding, condition and per-iteration step with the copies and the
  one-time exit store, so it is a shrink face inside the same admission
  window (constant trip, the emission budget) — the corpus's size leg
  holds with it running, and the growth faces (the 2x group + verbatim
  tail, the LCG group) stand down there.
- **`none`** — only the semantically required shape: the lowering, the
  tail-recursion rewrite (the language's constant-stack recursion law —
  deep tail recursion must run at every level, and at `none` the loop is
  the only shape that holds it), the deterministic RC insertion and the
  balance verifier. The RC discipline is the memory model, not an
  optimization, so it stays; everything else waits. This is the level a
  compiler bug is debugged against: an IR pass's effect on the emitted
  module reads cleanest with `rho run --opt none` beside it.

The constant-divisor strength reduction rides the same measured law as the
pass roster: the shift-plus-bias rewrite keeps only the power-of-two window
(`lab/results/i64-div-strength.json` holds the A/B — the multiply-high
magic path measured 1.1-2.0x slower than the native `div_s` on the built-in
engine and a wash on wasmtime, so it is gone from the tree), and the
anonymous heap layouts (cells, closure/dyn captures) intern by layout
content rather than nominal names (`lab/results/vtable-share.json`), so
same-layout instantiations share the registry row and the drop dispatch's
branch — the sharing invisible to dispatch by construction, the nominal
type law untouched.

### Constant folding and propagation

The compiler suite's `constprop.test.ts` holds the pins below;
`lab/constprop-bench.mjs` measures the folded shapes.

The pipeline's constprop step (`oir-constprop`) sits directly after
user-function inlining and before bounds-check elision — after inlining
because inlining is what turns a named-constant function
(`fn pi() -> f64 { 3.14159... }`) and a literal argument into local
dataflow the step can see; before elision because a folded index presents
the range analysis a plain `const` producer its chase already understands,
so folding can only strengthen the proofs downstream. The step is the
substrate's fold-and-GVN driver (`oir/constprop.ts`;
spec/internals/optimization-ir.md, Decision 4, step 2): per function it
converts the body onto the structured-SSA form, folds a pure operation
whose every operand is known into the operation's exact result, commons a
pure scalar operation twice computed with identical operand values
through global value numbering over the def-use graph, and removes the
producer instructions its own rewrites orphan (a bounded sweep — never a
general dead-code pass). The join-merge law falls out of block arguments
instead of a merge rule: a binding either arm killed joins as killed,
never as the pre-branch value, and a block argument every incoming edge
hands the same constant folds as that constant (the `if-join merge laws`
pins in `constprop.test.ts`; a stale pre-branch binding folding a later
read is exactly the miscompile shape the claimcheck's std/checked digit
probes hold). A function whose conversion bails keeps its original body
and the step skips it, the reason counted in the step's census fields —
there is no second constprop (the fallback retirement,
spec/internals/optimization-ir.md Decision 7; the bail census
`lab/results/bail-census-2026-12-31.json` reads zero declines over the
whole corpus). The fold tables and the safety laws below are the one
law the step holds; the suite pins them through the whole pipeline.

The safety laws, each pinned: every folded value is bit-for-bit what the
emitted wasm instruction answers — integers wrap, shift counts mask, byte
results carry the masking law, floats fold only when every operand and the
result are finite (a NaN or `+-Infinity` answer keeps the instruction; a
NaN operand never folds through; `-1.0 * 0.0` folds to bit-exact `-0.0`);
comparisons fold against any known operands because their result is a
defined 0/1; casts mirror the emitter's convert table exactly
(`trunc_sat` float-to-int, saturating float-to-`byte`, unsigned
`byte`-to-float, bit-preserving `reinterpret`). Trap-shaped divisions are
never folded: `/` or `%` by a constant zero, and `MIN / -1`, keep the
binop, so the emitter's check still runs and the kind-3 trap record names
the same operands; `MIN % -1` is not a trap (wasm defines it to 0) and
folds. Only non-heap scalars are rewritten, so the RC discipline is
untouched by construction and the balance verifier re-checks every module
after the pass. A computation whose result feeds a `storeLocal` is never
rewritten to a copy — the loop passes downstream match the counter's step
spell one producer deep, and the spell survives verbatim. What the pass
deliberately does not do: no branch elimination (an arm's calls may have
effects it cannot see), no interprocedural purity analysis (an un-inlined
call stays a call), no SIMD folding, no general dead-code elimination.

### Interprocedural devirtualization

*The
compiler suite's `devirt-inter.test.ts` holds the pins below, the
`devirt/post-inline-inlined-caller` claimcheck probe pins the end-to-end
shape, and `lab/iterlazy/interdevirt-ab.mjs` measures the trio record.*

A specialization pass sits immediately after the same-frame devirtualization
pass (`devirt.ts`), before constant folding, gated behind
`devirtInterOpt` (default on; `false` holds every site's indirect form so
the A/B and the byte-identity pins ride one compiler). The same-frame pass
rewrites a `call_indirect` whose callee local provably holds an object of a
SAME-FUNCTION `allocClosure`; it cannot see across a call boundary, so the
function that dispatches through a fn value it received — or through a
field of a struct it received — kept its dynamic dispatch forever
(`std/iter`'s lazy view terminal was the measured shape: ~2x the
hand-rolled loop). The inliner is what makes the boundary visible: by the
time this pass runs, the callee's construction chain is usually flattened
into the caller's frame, so a caller-side walk over the same fact machinery
can prove, at a direct `call` site, what each argument holds — the object
of a specific `allocClosure` (a fn value), of an `allocDyn` (a trait-object
box), or of an `allocStruct` whose fields carry facts of their own (a heap
struct holding fn values, with the scalar constants beside them).

The rewrite is per-site specialization: the pass clones the callee (a fresh
`IrFunc` named `<base>$d<n>`, body copied verbatim), seeds the clone's
parameter facts with the site's, and runs the same-frame pass's own
rewriting walk over the clone — closure dispatches become direct `call`s of
`table[fnSlot]`, trait-object dispatches become direct `call`s of
`table[vtableSlot + methodIndex]` (the box's +12 is the vtable base and the
site's slot operand adds the method's declaration index over a `const`), a
non-heap field load whose struct fact carries a scalar constant becomes
that constant (the take-bound and dormant-flag words a view struct
construction folded into its temps), and a `loadField` through a closure
fact answers its captures (the written-once capture slots every hoisted
body reads its environment by). A clone commits only when its walk rewrote
something; a site whose seed proves nothing keeps the original, and the
original keeps its indirect form for every unprovable site — the emitter's
reachability walk drops it only when the last caller redirects and no table
slot names it.

Soundness rests on the same-frame pass's written-once laws extended across
the boundary: a closure's funcref slot and a dyn box's vtable slot are
written exactly once at creation and the surface language cannot name them,
so "this argument holds the object of THAT allocation" implies "a dispatch
through it lands on the table entry the site names", wherever the object
has travelled. A struct field's fact dies at any `storeField` through any
alias (the kill sweeps every local whose fact names the same construction
site), and every untracked channel — a call result, a heap read, a
redefinition, a branch merge whose arms disagree, a loop-carried
reassignment (the recording pass and stability fixpoint gate rewrites and
reported seeds identically) — refuses. A statically-dead arm (an `if` whose
folded condition takes the other side) is walked but not rewritten, so its
dispatches stay for the path that never runs. Capture-free closure facts
key on the funcref slot alone (the shared per-function thunk makes two
spellings dispatch-identical, so their sites share one instance);
capture-bearing facts keep their allocation site, because the same closure
expression evaluated twice can hold different capture objects. A local's
fact also dies at its LAST operand read: the walker counts each local's
reads over the whole body and drops the entry at zero remaining — a fact
is consulted only through a read (an argument's proof, a dispatch's
callee, a load's base, a copy's source), so the kill is invisible to every
decision, while a dead local's entry stops riding every later branch copy.
Without it the guard constants of a deeply nested match chain accumulated
into the map (one per arm level, both branches agreeing) and every `if`
merge copied, compared and serialized an O(depth) map — the quadratic the
big-match compile-scaling pin refuses. The loop
phases snapshot the counts and restore them between the recording walk,
the gated walk and the post-loop code (each phase re-walks the same text,
so no phase may see another's decrements), and every walk runs on its own
copy of an instance's seed — the walk mutates its facts map in place, and
a stored seed must reach round N+1's collect exactly as round N's rewrite
walked it in.

The budget is a two-sided pair: total cloned volume is capped in the
inliner's own instruction metric at the inliner's global budget value
(`SPECIALIZE_GLOBAL_INSTR_BUDGET`), and the instance law is the
monomorphizer's in miniature — one clone per distinct seed key per base
function (`MAX_INSTANCES_PER_FUNCTION` of them), specialization chains at
most `MAX_SPECIALIZATION_DEPTH` deep. Instrumented builds refuse every
clone whose body carries step stamps (a clone runs under a new name; a
breakpoint armed on the original would never hit). Both optimizing levels
run the pass — on dispatch-heavy code the pair (the pass plus its second
inline round) is net-shrink, the dead originals and collapsed dispatch
frames outweighing the clone copies, so the size level rides it at the
halved inline budgets exactly as the first round does; `none` builds never
run it.

The specialization's direct calls are created after the pipeline's inline
round, so the pipeline runs a SECOND `inlineFunctions` round right after
this pass (the same budgets and eligibility laws; the size level's halves
apply there too). That round is what turns the proven dispatches into
ordinary spliced code — a callee whose concrete type flows in from a
caller "cannot inline" at the engine, and the splice is the compiler-side
answer (the wasm engine's own inliner is the
same-frame pass's fuel; this one shares it). The round rides a widening of
the inliner's site law: a borrowed-env call site — `borrowRecv` on the
call, the callee's first parameter `borrowedRecv` (every devirtualized
fn-value dispatch, and a mut trait-object dispatch's dyn thunk) — now
inlines, binding the env parameter as a borrowed `loadLocal` read, the
shape rc-insert already balances alive-at-exit and the frame-end drop skips.

The measured record (`lab/results/interdevirt-trio.json`) rides the
std/iter trio A/B: the lazy driver's fused loop loses its two per-element
`call_indirect`s, the specialized terminal's scalar words fold, and the
splice collapses the per-element call frames; the eager and hand-rolled
spellings compile byte-identically across the switch (no specialization
surface). What stays deliberately unproven: the loop condition's
constant-bound shape (`while i < n && limit < 0 || ...`) folds its field
load but not the branch structure — constant propagation's loop regions
start fresh by design, so the constant pass cannot carry the folded bound
into the condition, and the bounds-check elision's counting law still
refuses the compound condition; both refusals are the constant/bounds
passes' own laws, and the record carries the residual honestly.

### The pass widenings

*The record,
`lab/results/widenings.json` — one block per widening on its kernel,
the wasmtime engine leg beside the V8 one, the reference-parity control
and the corpus compile time riding it. The compiler suite holds every
pin: `hoist.test.ts`, `unroll.test.ts`, `vec.test.ts`,
`escape.test.ts`, `strength.test.ts`.)*

Each optimization pass qualified a shape it could take, and the lab
notes recorded the refused counts. The widenings land one law at a
time, each re-riding its pass's own soundness argument with the new
shape named clause by clause — and every refusal that stays refused
keeps its byte-identical pin, so no rewrite that fired before a
widening moves by a byte.

**Hoist stage B — the header-neutral allocations.** The loop scan's
allow-list covered element accesses and plain scalar computation only;
an `allocStruct`, `allocEnum`, `allocClosure`, `concatN`, `storeField`
or `dropField` anywhere in the body rejected the whole loop. None of
them can write +12/+20 of any existing object: a fresh object has no
aliases, so constructing one (or concatenating a fresh string) touches
only its own words; a `storeField` writes a field slot of a struct — a
struct has no header words, and the type system keeps field stores off
collections and strings; a `dropField` releases one reference (`rho_drop`
writes the +0 strong count and nothing else) while any surviving
reference pins the object. Every other allocation shape still rejects
the loop.

**Hoist stage C — the per-receiver scan.** A call outside the
header-neutral set (a user function, a runtime mutator or consumer,
`rho_str_concat` and friends) rejects only the receivers it can actually
reach, never the loop wholesale. The reach proof is
alias-identity — each argument's root chased through write-once copies
(`loadLocal`, `declareLocal` init, `storeLocal` src) to a birth
instruction; two roots name the same object when they are the same
instruction, and a receiver is poisoned when some argument shares its
root or either side's root is unknown and both locals are heap-typed.
This is sound without an alias analysis because locals escape only
through call arguments and closure captures; the wild unchecked sets
and `callIndirect` still reject the whole loop, and `drop` stays an
exact-local death (the receiver's own local still pins the object its
hoisted words name). Per receiver the pass demands the local is never
written or dropped inside the loop and every site on it is
borrowed-receiver — the one-hop dup-temp resolution (the compound index
form `a[i] += v`) rides the same law with the borrowed-site demand
relaxed to exactly the unresolved receivers. Stage C is what lets
push-bearing loops qualify, and that surface is exactly where the
strength reducer needed its **frozen-value law**: a write-once copy
whose chain never reaches the induction is a frozen scalar — the
register reads the copy itself, never a re-derivation through its
producer chain (a descending re-derivation cancels two reads taken at
different program points into `i - i = 0` and drops a whole term off the
register base); a copy that DOES reach the induction still descends, because the
unroll's substituted index copies must resolve at the induction's own
rate.

**The unroll's init scan crosses the unswitch guard.** The
counting-loop 2x unroll read its counter's constant init from the flat
list before the loop, stopping at the first writer — so a loop the
unswitching emitted inside one arm of its guard `if` never unrolled
(the init sits before the guard, and the old same-list scan stopped at
the arm boundary). The scan now crosses one `if` ancestor under the
branch-exclusivity law: entering the loop's branch means the sibling
branch never executes on this path, so the sibling's writes to the
counter are ignored, and the parent list resumes at the guard's
position under the same first-writer and container-hazard rules. A
`while` ancestor never crosses — a loop nested in a loop's body
re-enters per outer iteration, and an init written above the outer
loop leaves the counter at its exit value on every re-entry, so the
constant would be wrong from the second entry on.

**Vec: the push-built buffer, the min-bound pair, the horizontal
add.** Three widenings to the vectorizer's recognition:

- *Push-built length tracking.* A buffer built with
  `rho_array_new_cap` and `push` fired through presize's own rewrite —
  its builder call, unchecked store loop and one post-loop length
  write all sit inside the scanned stretch (a fresh builder is
  length-neutral for every existing object), and the min-bound prelude
  re-reads the builder's final length at the loop. A raw `push` left
  in the stretch (a shape presize refuses) still keeps the scalar
  loop, pinned.
- *The min-bound pair.* A second receiver the build law cannot prove
  hoists its own `len(Y)` read into a prelude immediately before the
  main loop and adds one `i + step <= len(Y)` conjunct to the main
  condition — every window the loop executes is in range for it by the
  same argument the first receiver's bound gives, aliased receivers
  included (same-index windows with loads before stores keep aliased
  receivers' values equal). A build-proven receiver never gains the
  prelude, so the pre-widening shapes keep their exact rewrites.
- *The horizontal add.* A reduction body (`total += a[i]`) — one
  accumulator, one final image whose lanes add onto it — rewrites the
  horizontal add the lane vocabulary lacks into four lane extracts
  chained in the exact scalar association: bit-identical for IEEE add
  and wrapping i32 add. Bytes refuses (its lanes are packed 4-byte
  groups), and the debug build's overflow-stamped add refuses with the
  lane ops, as the step calls do.

**Escape promotion's five shapes** — the boxed enum (tag slot plus
per-(offset, heapness, width)-word payload slots, the partial-variant
null seed), the mut receiver through a borrowed field read, the
whole-value re-bind dissolved under its share law's field-write fact
(a write through either endpoint refuses into the heap path, whose
handle dup is the share), the branch-select merge
(slot stores out of the arms' allocations, the slots homed at the
carrier's bare declare) and the dying-container move — carry their own
section in the memory model (`spec/internals/memory.md`, escape
promotion), which states the slot laws and the refusal fence that
stays.

The measured record: the unswitch/unroll guard loop runs ~22x faster
compiled (the unroll now fires there), the escape kernels 2.4x–34x
(the promoted shapes' allocations and drops disappear), the push-built
vectorized read 1.5x, the hoist kernels and the min-bound pair within
noise to slightly ahead, the reduction within noise; the
reference-parity control (luma, fnv, mandel) stays byte-identical with
its walls flat, fir — whose tap loop the reduction legitimately claims,
association-preserving, output-identical — rides the measured leg with
the mover named; the corpus compile-time median is 1.005x (the widened
scans cost about half a percent), and the compile-scaling pins hold.

### Trait object representation

A `dyn Trait` value reuses the closure object shape. The box is a heap object with the
8-byte RC header, a type tag that routes `rho_drop` at the single payload slot, a
funcref-table slot at +12 — the first slot of the (concrete type, trait) vtable — and
the boxed value as a strong reference from +16. The vtable occupies consecutive
funcref-table slots, one per trait method in declaration order; slot base + i names a
hoisted thunk `dyn$Trait$Type$method` that loads the box's payload and tail-forwards to
the concrete impl method `Type__method`, so a dispatch is one slot load, an add, and a
signature-checked `call_indirect`. Boxes of the same (concrete type, trait) pair share
one vtable; the emitter's dead-code walk keeps exactly the slots reachable code can
still name, like the closure bodies it already compacts. Because the box's type tag is
the payload layout's id, dropping a box runs the ordinary capture-disposal law: the
payload reference is released through its own type's tag, recursively, by the iterative
drop walk.

### Tail-recursion elimination (self and mutual)

Because the default build targets the wasm baseline, a tail call can only
become a loop (the opt-in `tail-call` tier's engine form is its own section
below). After lowering, a dedicated pass rewrites
every function whose recursive calls are ALL tail calls: the body is wrapped in
one `while` loop and each self call is replaced by binding its arguments to the
parameter locals followed by a jump back to the function entry. A run of N tail
iterations therefore uses one stack frame instead of N; the depth proof is a
tail-recursive count to 1,000,000 that completes where plain recursion overflows
the stack. The same rewrite covers mutual tail recursion: a strongly-connected
component of the module's direct-call graph where every member's calls to its
fellow members (itself included) are tail calls eliminates into one hidden
`$tco$…` trampoline — its parameters are the members' parameters concatenated
plus a selector naming which member's body to run, the loop dispatches on the
selector, and each cross-member tail call becomes the re-binding of the
callee's parameter slots, a selector store, and the same back-edge. Each
original function keeps its name, signature and export identity and becomes a
thin entry wrapper that seeds the trampoline's slots at one ordinary call; a
ping/pong run of 1,000,000 alternating tail calls completes in constant stack
where the plain form traps at the depth limit. All members of an eliminated
component share one return shape — a well-typed tail call forces the callee's
return onto the caller's, and connectivity spreads it across the component.

A call to the function itself qualifies as a tail call exactly when its result
flows to the function's return value unchanged: `return f(...)`, the function's
trailing expression, or the same position inside an `if`/`else` arm or a match's
unguarded catch-all arm (`_ => f(...)`). A block-shaped match arm in tail
position (`0 => { f(n - 1) }, ...`) also qualifies: the lowering suffix each
non-final arm emits is recognized as a transparent skip under a provable
flag-write discipline, and anything that does not match that exact shape keeps
plain recursion. In every other match arm — literal, variant, struct or guarded
— only the `return f(...)` form qualifies; an arm expression there stays a
plain call. In a unit-returning function a trailing self call in statement
position qualifies as well. Calls that do not qualify: a call under
`+`/`*`/any further computation, a call inside a `while` body (that
position loops, it does not return), and calls through function values.

The qualification law is all-or-nothing per component: a component with any
non-tail edge between its members — a call under further computation, a call
inside a loop body, a re-binding the argument shapes cannot admit — keeps the
depth bound everywhere. That is the honest wall of the 0.1.x lowering: the
fallback stays correct, and a run that needs unbounded depth through such a
component traps at the configured stack budget rather than misexecuting, while
self-recursion inside its members still eliminates through the singleton path.

### Tail calls to the engine (`return_call`, the `tail-call` tier)

*The
compiler suite's `tailcall.test.ts` holds the pins below; the engine probes
and the off-build byte-identity record live in `lab/results/tailcall.json`
with `lab/notes/tailcall.md`.*

Where the loop rewrite cannot or does not go, the declared tier
(`features: ["tail-call"]`) lets the EMITTER answer a lowered tail call
with the proposal's opcode instead of call-then-return, so the caller's
frame does not survive the call. The shape the emitter matches is the RC
pass's own output: a `call` immediately followed by the `return` of the
call's result local — the lowered form of `return f(...)`, a trailing call,
or an `if`/match arm's explicit tail return. These are the edges the
tail-recursion pass leaves plain: a tail call into a function that does not
close a cycle back, a cycle the pass disqualified (a non-tail cross edge, a
captured parameter, a body past the size bound), and the hidden
`$tco` trampoline's own entry wrappers.

Why the shape is exactly safe: the IR `call` already transfers its heap
arguments into the callee and the IR `return` already transfers its source
out of the function, so the adjacent pair states the tail call's ownership
contract twice; the result rides the operand stack from callee to the
original caller with no local round-trip, and `__rho_live_objects` answers
identically. Adjacency is the conservative filter — rc-insert emits nothing
between a call and its return except the frame-end drops it puts in front
of every return, and a live reference at the tail (a heap parameter or
local still owned) puts exactly those drops between the pair, breaking the
match. A site that fires therefore owns nothing but the value it is handing
on; a site that does not keeps the plain bytes. The callee's flattened
result widths must equal the caller's (wasm validates `return_call` only
against the caller's own result types), and the stack-budget discharge and
the debug shadow-stack pop run before the opcode, so both accounting views
stay exact through any length of tail chain.

The honest wall is the INDIRECT form: every lowered
fn-value and trait-object dispatch holds at least one owned reference alive
at the tail — the let-bound value's own release, or the method receiver's —
so its release always sits between the dispatch and the return, the
adjacency match never fires there, and the plain bytes keep every such
site. A deep fn-value cycle therefore still traps at the budget with the
tier on (what does fire under the gate are the statically-known `fnref`
wrapper bodies, whose own direct tail pairs are adjacent). Lifting the wall
needs an rc-insert-level tail law and lands with its own proposal.

The gate follows the tier law: the shape is per-byte exactly like SIMD's,
so a declared build whose emitted code carries no `return_call` stays
baseline and records nothing, the off build's bytes are byte-identical to
the pre-tier emitter, and a host probes the recorded tier with the tiny
`return_call` module in `features.ts` before instantiating.

The pass bails — leaving plain, correct recursion in place — when a
parameter's value is captured by any closure created inside the function
(disqualifying the whole component), when a call's argument shape cannot be
re-bound safely, or when the transformed body would exceed 25,000 instructions
(a machine-generated multi-thousand-arm match would otherwise collapse into one
loop body past what engines instantiate as a single code object; the
trampoline's bound sums its members' bodies). The rewrite keeps the RC
discipline: re-binding
a heap-typed parameter drops the reference it replaced, loop iterations release
their own temporaries at the back-edge, and `verifyRcBalance` checks the
transformed bodies — trampolines included — like any lowered loop.

### The emit shapes: the extends, the switch dispatch, the constant splat, the identity-pair fold, and the adjacent stack ride

*The compiler suite's
`instruction-coverage.test.ts` holds the emit-and-run pins,
`scan.test.ts` the re-recorded vocabulary sweep, and
`lab/results/opcodes.json` the A/B with `lab/notes/opcode-coverage.md`
naming each family's state.*

Five emitter laws, each a bit-identical rewrite of the bytes it
replaces:

- **The signed narrow reductions** — `emitNarrowReduction` and the
  `reduce8`/`reduce16` helpers spell ONE `i32.extend8_s`/`i32.extend16_s`
  (0xC0/0xC1) where the shift pair (`const N; shl; const N; shr_s`)
  spelled four instructions. The extend reads the same two's-complement
  word the shifts produced. The i64 twins have no production site: the
  narrow types are i32 words.
- **The enum-match switch dispatch** — `lower/match.ts`'s
  `tryLowerSwitchDispatch` recognizes the shape (every pre-terminator
  arm a payload-free variant pattern with no guard, tags contiguous
  from their base, at most eight default-fill entries below it, the
  terminator the wildcard or absent) and emits one IR `switch` node the
  emitter spells as one `br_table` over one nested void block per
  target — shared exit, fallback, cases innermost-first — with every
  tag outside the case set routed to the fallback (the tag is the
  scrutinee's own clean index, so the table needs no bounds check on
  either side). Sparse matches, payload patterns and guards keep the
  armOk chain and its O(N) law. The node is threaded through every IR
  walker (bounds, constprop's N+1-arm merge, RC insert and verify,
  inline, tailrec, devirt, unroll/unswitch/vec/strength/hoist, the emit
  plan, scan, reach); the scan vocabulary carries `br_table`'s label
  vector and its stack delta.
- **The constant splat's literal** — a `simdSplat` whose operand the
  plan serves as a constant emits the whole vector as one `v128.const`
  (0xFD 12), the lane value replicated little-endian across the sixteen
  payload bytes. The scanner decodes the literal; the scan sweep pins
  that 12 occurs (the decode arm is live) and that `i8x16.shuffle` (13)
  still never occurs.
- **The identity-pair fold** — `FnPlan.pairFold`: `(a as i64) as i32`
  and every widen-to-64-then-read-32-bits-back chain (through
  write-once carrier copies, each hop claimed) re-emits the second
  convert as a plain read of the pair's original source; the extend is
  dead because both 64-bit extensions preserve every bit the wrap and
  masks read back. A pair either of whose halves another fold claims
  (a const-at-use reader, a deferred producer, a sign-fix convert) is
  refused.
- **The adjacent stack ride** — the temp-IR diet: a producer whose sole
  read is the ADJACENT next instruction's condition, store source or
  return source loses its trailing `local.set`, and the consumer loses
  its `local.get` (the value pushes and the branch, store or return
  pops it — the `if` emit case consults the same `skipGet`
  suppression `pushOperand` applies). This is the while-condition
  fold's straight-line twin, riding the same `deferSet`/`skipGet`
  machinery; every other fold's claim on the producer or the operand
  refuses the pairing. The compile-time budget is one linear walk per
  function list, and the compile-scaling pins hold on the composite.

Beside these, std/atomic's rmw family (`sub/and/or/xor/xchg`
in both widths, every one answering the OLD value through the plan's
one-instruction `atomicRmw` inline) and `memory.atomic.wait64` as
`pollI64`/`AtomicI64.poll` ride the same emit plan —
`tools/threads.test.mjs`'s API driver pins
the whole surface's answers.
