# Loop unswitching: the branch-level hoist, measured and shipped

Item 20's codegen lever. A loop whose body tests a condition no iteration
can change executes that test N times; the pass
(`packages/compiler/src/unswitch.ts`) evaluates it once — the condition's
pure scalar chain hoists before the loop and the loop emits twice, one
specialized copy per arm. The transform is the branch-level cousin of
`hoistInvariantAccess` (invariant operand loads) and runs in the same
pipeline window as the loop rewrites: after `presizeComputedFills`, before
`unrollLcgRecurrences`/`unrollCountingLoops` and rc-insert, so both copies
are ordinary code to rc-insert and the hoist/strength/coalescing passes
annotate and fold each copy independently.

## 1. The invariance law

There are no phis in this IR — a value is a local slot — so "the condition
cannot change across iterations" is exactly "no instruction in the loop
writes the slot". The gate walks the whole loop subtree (condition instrs
included: they re-run before every iteration), every depth. Two shapes
cover the lowering's output:

- **leaf**: the `if` reads the invariant local directly; nothing moves.
- **chain**: the condition temp is produced inside the body, flat, before
  the `if`, exactly once, by a pure scalar chain — consts, loads of
  invariant leaves, trap-free binops and unops, casts, bit
  reinterpretations. The chain clones once before the loop (into the
  original temps, which the deletion leaves write-once) and deletes from
  both copies. A **reader law** backs the deletion: every read of each
  chain temp in the loop subtree must belong to the chain or to the
  candidate `if` — the instructions the rewrite removes.

Not admitted, on purpose: calls (no purity machinery is borrowed — a call
is not pure), field/payload/tag reads (their memory can be re-stored per
iteration through any alias), heap leaves, any temp written twice in the
subtree, and an `if` deeper than the body's top level (v1 scope).

## 2. The trip law

Unswitching costs one loop-header test per loop ENTRY and wins one branch
test per ITERATION, so a loop that runs at most once in the dominant case
pays for the copy and keeps nothing. The only static trip evidence this IR
offers is the counting shape the unroll passes already gate on, demanded
in full: condition exactly `k < n` over plain loads (all three spellings
the pipeline produces — the lowerer's two raw forms and the folded
post-coalesce form), the counter's init an exact constant written before
the loop, the step exactly +1 in the body's last flat position, the bound
a compile-time constant whose single write precedes the loop (unroll's
write-once chase, ancestor chain included), and `bound - start >= 2`. A
runtime bound cannot prove its dominant trip and refuses. No upper trip
cap: the body doubles once, not per trip.

## 3. The size budget and the trap law

The budget counts the **whole body subtree** (arms, step, nested
containers — everything duplicates): at least MIN_BODY = 4 instructions
(the unroll floor), at most MAX_BODY = 96; at most 8 unswitches per
function (the unroll passes' module-bytes guard). Measured cost on the
A/B kernels: +150 bytes (small arms) to +162 bytes (wide arms) per module
of two unswitched loops — about 75-80 bytes per loop, recorded here as
the cost side, not chased.

Traps do not move, structurally: each copy executes exactly the taken
arm's operations in the original order, and the other arm exists only
inside the copy whose hoisted guard never lets it enter. The taken arm's
traps (bounds records, division faults, debug overflow checks) run at the
same points on the same values; the untaken arm's traps never executed
before and have no execution to run in after. The chain has its own gate:
a hoisted instruction runs even for a trip-0 loop, where the original
never ran it, so the chain admits only never-trapping ops — integer
division/remainder refuse outright, float division never traps and is
admitted, and `add`/`sub`/`mul` admit unless they carry the debug build's
overflow-check stamp (`isOverflowCheckedBinop`), which must stay at its
per-iteration site. The unit suite pins both directions: a trip-0 loop
whose chain divides by a data-zero stays clean (the refusal keeps the
trap at its site), and an untaken arm's out-of-bounds access never fires
while the guard picks the other arm and fires exactly when the guard
picks it. The balance verifier re-checks the module after the
duplication; the debug build's step stamps clone with their statements,
and the copies are mutually exclusive, so each statement steps exactly as
often as before (pinned by a step-hook test that counts: the taken arm's
statement steps `trip` times, the untaken arm's statement never steps).

## 4. The measurement

`lab/unswitch-ab.mjs`, era compilers per the strascii pattern: the same
kernel compiled by the fork-base compiler (master d1a31d1b, no pass) and
by this lane (the pass), interleaved so both sides share the machine's
load window. Kernel: a constant-trip 4,000,000 strided i64 accumulation
whose guard selects the op — the guard rides an array element (a runtime
call), so no compiler can fold it; two loops per main, one per guard
value, one checksum line each. `guard-small` arms `acc += (i * 7) as
i64` / `acc -= ...`; `guard-wide` arms add a `% 13` / `% 11` term
(strength-reduced to mul-shift series). `control` is the same loop
without the branch — **byte-identical modules from both compilers**
(asserted), so its ratio is the harness's own noise band. V8: min-of-25
interleaved rounds after 3 warm-ups with the 8-round churn guard (green
throughout). wasmtime 40.0.0: min-of-25 interleaved whole-process spawns,
stdout/exit/stderr equality asserted per round. Machine: M4 Pro under
~5 parallel agent lanes (loadavg 1m 2.8-4.2 across runs); only
within-record ratios are claims.

Three full runs, every direction agreeing (post/base, lower is better):

| kernel | engine | run 1 | run 2 | run 3 |
| --- | --- | --- | --- | --- |
| guard-wide | V8 | 0.826 | 0.776 | 0.799 |
| guard-wide | wasmtime | 0.840 | 0.870 | 0.858 |
| guard-small | V8 | 0.901 | 0.939 | 0.980 |
| guard-small | wasmtime | 0.915 | 0.942 | 0.976 |
| control | V8 | 1.003 | 0.942 | 0.988 |
| control | wasmtime | 1.064 | 1.008 | 1.035 |

Readings, honestly bounded:

- **guard-wide ships it**: 14-22% faster on both engines, all six
  measurements far outside the control's noise band (the control's
  spread, 0.94-1.06 on byte-identical modules, IS the band).
- **guard-small is a small, consistent win**: 0.90-0.98, every
  measurement below 1.0, but the loaded runs sit near the band's edge.
  The branch test is a fixed few instructions per iteration; on a
  ~12-instruction body that is a modest fraction and the bursty-load
  noise eats into it.
- The win GROWS with body width rather than shrinking, which rules out
  the naive "fewer branch tests" accounting alone: removing the branch
  also removes the merge block and its join from the loop body, and a
  straight-line body schedules better. The plausible mechanism is the
  shape simplification, not the saved `br_if` — unproven here, stated as
  such.
- Checksums (equal across compilers, both engines, every run):
  guard-small `55999986000000` / `-55999986000000`; guard-wide
  `56000009999982` / `-56000009999982`; control `55999986000000`.

Committed record: `lab/results/unswitch.json` (the last full run; its
`all` arrays carry every round). The composition note: the specialized
copies are ordinary code to every later pass; the counting-loop unrolls
do not take them today because their counter init sits outside the guard
`if` and those passes' init scan is same-list — a possible follow-up, not
claimed as part of this lever.

## 5. Decision

The pass ships: unambiguous win on the wide-body shape on both engines,
no negative measurement anywhere (12 guard-kernel measurements, all
< 1.0), refusals tight enough that the corpus is untouched (claimcheck
GREEN=813 RED=0 unchanged; every example compiles, runs and leak-checks
identically). The known ceiling — runtime-bound loops refuse for lack of
trip evidence — is the honest scope, not a defect: a dominant-trip guess
for those is exactly the speculation the trip law forbids.
