# vec-fixed slice — fixed-array windows in the loop vectorizer (2026-12-26)

The perfopt audit's rank-8 lever — vec148's recorded owed item
(`vec148.md`: "not delivered in this slice (honest no-go): fixed-array
windows ... recorded as owed, not silently skipped"). This note records what
landed, the per-representation design, the laws that held, and the measured
wins. The record is `lab/results/vec-fixed.json` (the harness leg is
`lab/vec-ab.mjs --mode=fixed`).

## What landed

`packages/compiler/src/vec.ts`, riding the existing plan/build machinery:

- **The constant bound.** The counting-loop law gains the literal-bound
  spelling: `while i < 16` lowers (pre-coalesce) to
  `[loadLocal i, const, binop lt]` — the cond's bound side may be the const
  itself. A constant bound proves no length, so it admits exactly one
  candidate shape: the fixed-array full widening below. A length-bound
  loop that carries a dispatch site keeps refusing (`body shape`), and a
  constant-bound loop with plain Array/Bytes sites refuses (`body shape`) —
  the two shapes need different rewrites, and one candidate carries one.
- **The dispatch shapes (N <= 16 over a group binding).** A fixed array
  `[T; N]` is a value struct: its members are frame slots, and the
  runtime-indexed element access is one index `switch` — case k reads (or
  writes) member `start + k`, the out-of-range index taking the
  `__rho_trap` fallback (`lower/indexing.ts`'s `emitFixArraySwitchRead`,
  `lower/statements.ts`'s `lowerFixSwitchWrite`, and `lower/loops.ts`'s
  by-`for` spelling — one classifier covers all three). The recognizer
  classifies a switch as a fix dispatch when its condition is the counter,
  its base is 0, and every case body is exactly one uniform `groupGet`
  (one elem temp, one group local, member `memberBase + caseIndex`) or one
  uniform `groupSet`, or every case is empty (a discarded read — dropped).
  The length is IN THE TYPE and also in the dispatch shape: an index below
  the case count never reaches the fallback.
- **The full widening.** With the bound a compile-time constant B and the
  whole index range (`start .. start + B - 1` over the exact counter)
  below every dispatch's case count, the scalar loop cannot trap, so the
  rewrite replaces the loop with STRAIGHT-LINE WINDOWS over the frame
  slots: per window of `step` members, `step` member `groupGet`s assembled
  into one v128 (the splat of lane 0, one `simdReplaceLane` per further
  lane — the assembly IS the window load, because a value-struct receiver
  has no memory to load from), the body's lane ops mapped exactly as the
  loop shapes spell them, and the stores scattered back with lane extracts
  + `groupSet`s. The reduction chains each window's lanes onto the
  accumulator in the scalar order, window after window — the same
  exact-order law. The tail is the original loop moved whole, re-based at
  `start + windows * step`, so the leftover elements and the counter's
  post-loop value keep the scalar's own shape. The lane families are the
  loop shapes' own (f32x4/i32x4 at step 4, f64x2/i64x2 at step 2).
- **The operand copy chase.** The for-range loop variable
  (`declareLocal v init=elem`) and the expression temps' loadLocal plumbing
  sit between the dispatch sites and the body's ops; operand resolution,
  the flavor walk and the reduction root now chase write-once copies to
  the planned root, and each op plan records its chase-resolved operands
  for the rewrite. This also admits loop shapes it previously refused for
  the same spelling reason (a load read through a `let` copy) — new
  admissions only, the admitted shapes' rewrites are unchanged.

## What refused (the honest split)

- **N > 16 over a group binding** (`for v in a` snapshots the array into a
  heap buffer and reads it through `rho_fix_getg_b`) and **every
  memory-backed receiver** (a heap struct's inline fixed-array field:
  `rho_fix_getg`/`rho_fix_setg` at `obj + off + idx * stride`) refuse with
  the call family's `unsupported call`. The audit's design note is the
  law: there is no length word at +12 for a window check and no
  contiguous-carrier header the window helpers trust — the Array/Bytes
  windows address `*(recv + 20) + idx * stride`, a shape the snapshot and
  the inline field do not have. Honoring them needs a fix-window accessor
  family of its own (emitter surface: ELEMENT_ACCESS entries, the
  fe-access expansion, the bounds/hoist/rc tables) — its own slice,
  recorded as owed, not silently skipped. Both refusals are pinned
  (vec-fixed.test.ts, the A/B recognizer legs).
- The per-shape refusals, each with its own reason: a bound that reaches
  past a case count (`trap parity` — the scalar traps, the widened code
  has no trap to keep parity with), a trip shorter than one window
  (`size budget` — nothing to widen), a SIMD-vector or otherwise
  non-scalar element word (`fix element`), a narrow element's
  wrap-sensitive op (`narrow mask` — the same word-slot law the loop
  shapes keep), a compound write's multi-instruction cases (`body shape`),
  a body mixing dispatch sites with plain sites (`body shape`), and the
  parameter-bound dispatch loop (`bound is not a length`, unchanged).
  A bool or byte element's pure COPY fires on purpose: the slots hold
  already-masked words, so a word copy is exact, and every op that could
  distinguish the widths carries the narrow mask and refuses.

## The laws, and how they held

- **Trap parity.** The widened shape never traps because the scalar's
  dispatches cannot: the range law (`start + B <= min(caseCounts)`) is the
  no-trap proof, the body law refuses every trapping op (integer division,
  the debug build's overflow-stamped ops), and the tail keeps the scalar
  body whole for the leftover elements. A bound past a case count refuses,
  and the refused build is byte-identical to its off-tier control (pinned).
- **Bit identity.** Every admitted kernel answers the same printed bytes
  with SIMD on and off — the A/B harness enforces stdout equality per run,
  the suite sweeps sizes 1..16 per width family (exact windows on 16/8,
  the re-based tail on every odd size), the reduction's toBits is pinned,
  and the off-tier build carries no v128 work at all.
- **No reassociation.** The reduction chains each window's lanes in the
  scalar order and hands the accumulator to the next window — one scalar
  sequence, window after window.
- **Value semantics is the alias law.** Distinct group locals never alias;
  same-local read+write is the in-place read-modify-write shape the
  loads-before-stores window order keeps exact (each window's members are
  disjoint from every other's). The get-after-set refusal stays for
  uniformity with the loop shapes.
- **SIMD-off byte-identity.** The pass still runs only where the SIMD tier
  is on; a refused shape compiles byte for byte to its off-tier control.

## The A/B record

`lab/vec-ab.mjs --mode=fixed` → `lab/results/vec-fixed.json`. The shape is
the offset leg's: ONE scalar source per config (the dispatch loop over
`[f32; 16]`-class locals, hand-indexed and for..in spellings), compiled
twice by this compiler — the default build (the widening fires) against the
`features: []` build (the plain dispatch loop) — min-of-25 interleaved
rounds + 8-round churn re-check on V8, min-of-10 whole spawns on wasmtime,
a zero-rep base timed as a third interleaved side, stdout bit-equality and
live-objects == 0 enforced per run, the calibration read before and after
(healthy both ends, ratio 0.88; load 1m ~3.7-4.2 over the run — walls are
floors, the within-record ratios are the claims).

| kernel | V8 simd/scalar | wasmtime simd/scalar | notes |
|---|---|---|---|
| dspmap-f32-16 | 0.183 (5.5x) | 0.012 (86x) | two loads one store over [f32; 16] |
| dspreduce-f32-16 | 0.226 (4.4x) | 0.023 (43x) | the exact-order f32 sum |
| dspmap-i32-16 | 0.253 (4.0x) | 0.011 (89x) | xor + add over [i32; 16] |
| dspmap-f64-8 | 0.159 (6.3x) | 0.013 (77x) | the width-2 f64x2 family |
| chain-f32-16 | 0.200 (5.0x) | 0.012 (86x) | the lane-exact float chain |
| forin-map-f32-16 | 0.171 (5.8x) | 0.012 (86x) | the by-`for` spelling |

Churn clean on every config, both engines. The wasmtime ratios are the
honest surprise: the scalar twin's per-element 16-case `br_table` dispatch
is what wasmtime compiles worst, and the widening deletes it whole; the V8
ratios are the loop-shaped win (the dispatches gone, four lanes per op).
The kernels are small (one 16-element pass per rep), so the loop-entry and
checksum overhead rides both arms equally — the whole-spawn ratio is the
conservative reading, and the kernel-only ratio (the base subtracted) lands
within rounding of it.

## Tests

`packages/compiler/test/vec-fixed.test.ts` (29 checks): the firing shapes
(the hand-spelled DSP map over a `[f32; 16]` local, the for..in reduction
and map through the loop variable's copy chain, the same-local RMW, the
value-struct field chain's member base, the copy shape, the re-based
start), the exactness sweep per width family (f32x4, f64x2, i32x4, i64x2
over sizes 1..16 — the re-based scalar tail on every odd size), the
reduction's bit-identity pin, the refusals with their reasons (trap parity,
size budget, fix element, narrow mask, body shape twice, bound is not a
length, and the two owed no-go pins with their byte-identity controls), and
the rewrite's runtime law (the counter's post-loop value, the shared
image, the i32 bitwise and i64 shift families). The compiler fast suite
passes (6527 green; the wall pins skip per their load guards — the batch
gate's lanes carry the machine); `vec.test.ts`, `vec148.test.ts`,
`vec-offset.test.ts`, `vec-guard.test.ts`, `simd.test.ts` and
`vec-layout.test.ts` stay green unchanged (191 checks).

## Found along the way (not this lane's)

Two pre-existing master behaviors the probes ran into, recorded here
because the A/B drivers and the tests route around them:

- A runtime-indexed WRITE through a value-struct field chain
  (`g.rows[i] = v`, `value struct` with a fixed-array field) lowers to a
  dispatch whose cases are EMPTY — the write is silently dropped
  (probed byte-identically on pristine master@48819a3fd; the direct
  binding's write `c[i] = v` is unaffected). The lane's tests exercise the
  field chain's READ only.
- A plain `struct` is a heap struct, so a struct-literal local's field
  chain rides the memory path (`rho_fix_getg`) — the switch shape needs
  the `value struct` spelling (or a direct `[T; N]` local). The
  recognizer reads the lowering's shapes either way: the memory path
  refuses as the no-go above.
