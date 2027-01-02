# rho — what remains

Numbers are never reused.

**This file is an implementation reference, nothing else.** It is the list
of work not yet done, written so an implementer can land each item whole.
It keeps no record of what is done: an item leaves this file in the commit
that meets its acceptance, and nothing here says "landed", "stands" or
"in flight". The law lives in the
standard documents only — `spec/` for the language, the ABI, the style and
the versions; `docs/` for the gates, the status and the errors; `lab/results/`
for the measurements — and those are the files this project maintains. A
landing writes its law into the spec and its numbers into a record, then
deletes its item; it never summarizes itself here. Nothing outside this file
may cite a todo item: no "item 52" in a spec chapter, a lab note, a source
comment or a test name — a document that needs the law states the law, and
points at the spec section that holds it.

Working rules for every item:

- One item per landed whole, `pnpm build && pnpm test` green, `master` merged
  first: an item too large for one commit names its slices in its own text,
  each slice green, reversible and merged in order, and the item leaves when
  the last slice lands.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index turns red when a change skips the docs.
- Each item is written as **Why** (the observation that makes it a problem),
  **Change** (the rule to implement) and **Acceptance** (the test that proves
  it) — the present tense describes the tree before the item, never after.
- A feature is called working only when a test compiles and runs it; a
  performance lever lands with its A/B record under `lab/results/`; a refusal
  lands with its diagnostic, its fix and its page in `docs/errors.md`.
- The landing commit deletes the item, writes the law into `spec/` (and the
  site's spec port), the measurement into `lab/results/`, and the decision —
  if the item settled one — into `spec/charter.md` or the reference chapter it
  belongs to, and removes every "item NN" pointer the work touched.
- An item in flight names its lane in the Order section; the lane's merge
  deletes the item, it does not annotate it.
- **Every command is memory-bounded.** No agent or lane starts a fuzz,
  test, build, benchmark, profiler or measurement command without a hard
  resident-memory ceiling over its whole process tree: the default is
  2 GiB per process and 4 GiB per command tree, and any heavier run names
  its bounded budget in advance and runs alone. `nice` only lowers
  scheduling priority, and Node's `--max-old-space-size` bounds only the
  JavaScript heap; neither bounds native V8 or WebAssembly compiler
  allocations. A breach kills the whole process group, is recorded as a
  finding with its command and seed, and is never auto-respawned. Launch
  every heavy command through `tools/memwatch.py run … -- <command>`,
  which enforces these ceilings, and keep `tools/memwatch.py watch`
  running as the safety net for commands already started without it.

## Language

### 169. The compiler makes abstraction free: three measured taxes and the census

**Release class.** Included — the three taxes are measured costs, not
missing capability: the generic code compiles and runs, and what this item
cures is its speed. The substrate they are cured on is item 184's, which is
blocking; a gap behind a promise row holds the cut by the mapping below.

**Why.** The numeric stack is generic over dtype and handle, and the
compiler charges three taxes on that today. One reference run (2026-12-27:
one M4 Pro, one-minute load average about 3, V8 only, a 65536-element
`f32` `y[i] = y[i] + a * x[i]` over 200 repetitions, minimum of 11
interleaved rounds; ratios within that run only, not a `lab/results/`
record) measured:

1. an element access through a struct field path inside the loop
   (`y.data[i]`) costs about twelve times the same access through a local
   binding of the array (116.9 ms against 10.0 ms), and a read-only field
   path about five times (39.5 ms against 8.3 ms) — generic or not makes no
   difference;
2. a per-element call through a monomorphized trait method with an array
   argument (`d.load(a, i)`, `d.store(a, i, v)`) costs about ten times
   direct access even with the arrays bound to locals (67.6 ms against 6.7
   ms) — about 2.3 ns per call, the order of a call that did not inline;
3. a loop whose bound is a parameter keeps its per-element bounds checks
   and runs about 1.5 times slower than the same loop bounded by
   `x.len()` (10.0 ms against 6.7 ms; 4.4 ms unchecked), where the elision
   law recognizes only a length-shaped bound.

The same run places the plain array loop with its checks elided below a
hand-written JS `Float32Array` loop (0.85x; 0.56x unchecked) and the
parameter-bounded one above it (1.27x): the scalar baseline is reachable,
and these taxes are what separate a generic library from it. Separately,
no record compares the SIMD-off scalar baseline with JS TypedArray across
the kernel surface, and the loop vectorizer fires only on the direct
length-bounded shapes ("bound is not a length", "body shape" and
"unsupported call" refuse every shape through a handle). The
structured-SSA substrate the cures are built on is item 184's.

**Change.**

- **The reference run becomes a record first.** The three shapes, re-taken
  on both engines under item 173's harness and saved under `lab/results/`
  before any cure lands, are the A/B baseline of every cure; the numbers in
  this item's **Why** are one machine's reading that motivated them.
- **Cure the three taxes on the substrate, each measured — never as one more
  legacy recognizer.** An element access whose receiver is a field path of a
  place lowers to the code the access through a local of that field makes
  (one load, no retain or release, no helper the local spelling would not
  call) — a lowering cure, written once. A monomorphized trait or generic
  method leaf with array arguments inlines with its arguments borrowed — the
  inline and read-only-parameter machinery on item 184's callee summaries,
  not a fifth copy of the summary. A loop bounded by a value the analysis
  cannot tie to a length gains a one-time prelude (`n <= x.len()`) that
   proves every access in range, in place of the per-element check, the
   first-trapping-site law preserved — a range fact on the loop tree. A cure
   that would add another shape recognizer beside the substrate's facts is
   refused: the cure reads the facts layer's queries (item 184's slices 1
   and 2 landed them). Each cure lands with its own A/B record
  under `lab/results/` and the reference run's shape as a pinned test.
- **What a pass may assume.** Aliasing is never absent (the landed storage model): no pass
  assumes that two parameters, two handles or a handle and a slice name
  different storage, and no `noalias` exists. A pass may use two facts only:
  a callee summary — this function writes nothing through this parameter,
  proved from its body and the bodies it calls, an unknown callback counting
  as a write — and a call-free region — no call and no store through a
  possibly-aliasing reference intervenes between two loads. Both are item
  184's slice 2, computed once over the block-argument form with one query
  interface every pass reads, in place of the per-pass name lists
  (`rcborrow.ts`'s four summaries and the bounds pass's per-shape rescans).
  Contiguous versus strided access is a third fact of the same kind.
- **The census before the floors.** The first SIMD-off-versus-JS-TypedArray
  record over the whole kernel and ndarray surface on both engines is the
  first deliverable (item 173's harness); every gap it names in the compiler
  is cured here, and until a gap is cured it is stated with its number in
  the package READMEs' comparisons (item 173).
- **Which gaps hold the cut is a mapping, not a judgement.** The census
  files every gap under the operations and the contract rows it affects, and
  a gap holds the cut exactly when one of those rows is a promise row — a
  `features=[]` parity row or an accelerated operation's gain row (item 173)
  — and that row misses its floor because of the gap. A gap filed only under
  other rows (the Rust-wasm band, the small-array ratio, a compile-time row)
  does not. The mapping lives in the census record, is generated from the
  measurements (a promise row that misses and has no gap filed against it is
  itself a finding), and is drift-checked like every generated table, so
  reclassifying a gap is a change to a record and not a remark.
- **Inlining and cost.** Wrapper → core chains and small shape gates fold
  away; a monomorphic closure in `map`/`zipMap` inlines so a known callback
  has no indirect call in its loop. The budgets that stop either are
  re-measured, and a cost model is added only where a budget's failure is
  itself measured.
- **Bounds-check elimination** proves whole windows for slices, fixed
  arrays, views and strides while preserving the exact first-trapping-site
  law, and alias/stride mutation tests (a planted wrong fact) prove no pass
  miscompiles.
- **The vectorizer's law stays narrow, and explicit kernels carry the
  strided, transposed and small-integer paths.** Its remarks report every
  refusal reason and the reason text is part of the record.
- **Differential tests** over the corpus at `--opt none`, `size` and
  `speed`, SIMD on and off: every pass preserves trap parity, RC balance,
  deterministic output and exact float/NaN behavior. A per-pass
  owner/status table is published in the internal pipeline reference.

**Acceptance.** The three shapes of the reference run time within the
calibrated noise of their direct spellings on V8 and wasmtime, pinned by
calibrated ratio tests; IR review shows no call, retain or release from a
monomorphized leaf inside the numeric stack's hot loops; the census record
exists (item 173's gate) and carries the gap-to-row mapping; every gap it
names is cured, or at the cut is stated with its number in the package
READMEs' comparisons and still open here — except a gap filed under a
promise row that misses its floor, which holds the cut under item 173; the
wrapper-chain and known-closure shapes show direct inlined operations in IR;
bounds checks are eliminated where whole-window range proofs hold and kept
where they do not; the mutation tests pass; the vectorization remarks name
their reasons; the differential corpus is identical in results across every
configuration; the status table exists; a planted regression in any cure
fails the calibrated gate.

### 184. The structured-SSA substrate: the optimizer moves onto it, whole

**Release class.** Blocking — by the group's rule this is an architecture
defect, not optimization room: item 169's cures (callee summaries, call-free
regions, ranges, strides) are the substrate's natural analyses, and written
on the legacy shape-matching IR they are one more recognizer each — the
fifth copy of "this function does not write this parameter" (`rcborrow.ts`
carries four) and another spelling for the bounds proof to match. The
optimizer moves in one release, and the legacy loop passes go with it. The
owner decided this on 2026-12-28 (the record's Decided block), after first
classing the item included.

**Why.** The optimization record chose structured SSA with block arguments.
Today that substrate is 1,684 lines under `src/oir/` that serve a single
constprop/GVN slot, decline every function with a `while` (51.2% of the
functions bailed in the second GVN round's census), are never stored, and
run nowhere by default; the release path is the legacy shape-matching IR.
The substrate is not short of a loop form — `form.ts` already builds a
`while` with block arguments — it declines loops because the legacy loop
passes match the lowerer's spelling, and a converted loop re-spells the
induction and the condition: the step-2 A/B measured the cliff at up to 30x
on a kernel when a converted function kept the GVN's win and lost every
downstream pass. That cliff is why a half migration is the worst state: two
pipelines, each new feature lowered twice, every pass proved twice. The
legacy passes the move covers are seven files of about 12,350 lines
(`constprop`, `bounds`, `hoist`, `strength`, `unroll`, `lcgunroll`, `vec`);
the compile-time headroom is there (the same A/B reads the substrate at
0.99x of the legacy compile time over nine programs, its worst single
program 1.48x, its best 0.77x); and the latest runtime A/B
(`lab/results/oirgvn-round2b.json`, 2026-12-26) reads 0.69x to 1.18x per
program inside the round-to-round drift — the substrate has no measured win
today because it runs on no loops, which is what this item changes.

**Change.** The optimization record's own order, landed as one item whose
gate is the last slice — no slice flips a default before the whole is
green, so the tree never carries two live loop pipelines:

1. **Loops on the substrate.** `while` legalized without a bail, the loop
   tree and block arguments over every function; no function declines for a
   loop. The two materialization laws the record already names stay (the brk
   exit's carrier slots, the heap rows' entry `declareLocal`).
2. **Effects, alias and range facts, once.** Item 169's two facts and the
   contiguity fact as one analysis over the block-argument form — callee
   summaries (an unknown callback counts as a write), call-free regions,
   alias facts on values, induction variables as header arguments, ranges on
   the loop tree — with one query interface every pass reads. The four
   `rcborrow` summaries and the bounds pass's per-shape rescans are replaced
   by it, not kept beside it.
3. **The seven passes move, each behind the differential harness** and each
   with its own record: constant folding and GVN first (global value
   numbering over the def-use graph), then bounds and range elision, then
   hoisting (effect declarations in place of allow-lists), strength
   reduction, unrolling, and the vectorizer last (legality from dependence
   distance, alias facts and ranges; the legal scalar fallback always
   emitted). A pass's legacy file is deleted in the slice that moves it.
4. **The default flips once**, when the last slice's gate is green; the
   legacy loop passes are gone by then, so there is nothing to keep side by
   side. `--opt none` never changes: the lowering-plus-RC scalar oracle both
   are debugged against.
5. **The cost model** where a budget's failure is measured — the
   vectorizer's profitability and the inlining budgets.
6. **What keeps this item without surface, as pins and not as a claim.** The
   pipeline choice was internal configuration; after the flip there is one
   pipeline and the `optPipeline` field, its override bag entry and its
   `"oir"` value are removed from `CompileOptions` and `ProjectOptions`
   (they were never a CLI flag, a manifest key or an environment variable,
   and a pin refuses each). The architecture changes only by amending the
   optimization record with a new decision section and its evidence (the
   record's no-hidden-rewrite law), which is what makes every later pass a
   non-breaking change.
7. **The per-pass table** is generated from the source, every pass with its
   home, status and owner, and a drift guard fails on a stale table.

**Acceptance.** The differential harness (`tools/oir-parity.mjs`, widened to
the whole corpus at every opt level with SIMD on and off on both engines) is
green for the moved pipeline: stdout bytes, exit codes, trap records,
`__rho_live_objects` at exit and the bit patterns of every float answer
equal the legacy oracle's, recorded under `lab/results/`; no function
declines conversion for a loop (a census pins it); item 169's three shapes
time within the calibrated noise of their direct spellings through the moved
passes, and a promise row that misses its floor files a gap that holds the
cut (item 169's mapping); the compile time of the moved pipeline is within a
stated margin of the legacy oracle's over the corpus (the margin a number in
the optimization record, with the per-program worst named); the seven legacy
pass files are gone and the per-pass table lists every pass on the
substrate; the pins for the removed surface hold; the optimization record
carries its amendment with the gate's last green run cited; a planted
regression in any moved pass fails the differential gate; the full suite is
green.

## Order

The remaining numeric group's dependencies, as gates:

1. **The substrate first**: the structured-SSA migration's last acceptance
   rows (the residue the full suite names, the memory-law files re-taken)
   before the full matrix is taken — the matrix is measured on the final
   pipeline or it measures nothing that ships.
2. **Last**: the full numerical matrix on the final tree — the census
   re-taken on the landed cures, the floors judged on it, the records
   regenerated, the README comparison blocks riding them.
3. **Never on the critical path**: the abstraction-free work — the wrapper
   chain's dynamic dispatch and every other gap the census files under a
   non-promise row — stated with its measured number and worked as
   capacity allows.

A lane working on an item names itself beside it here; the lane's merge
deletes the item, it does not annotate it.
