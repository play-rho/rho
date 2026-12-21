# The relaxed-SIMD tier: the determinism probe (todo 20, Codegen row)

Todo item 20's Codegen row — "the relaxed-SIMD tier" — carries its own
warning: "relaxed SIMD as a default — trades a pillar for speed." The
pillar is determinism: the relaxed instructions leave
implementation-defined results where the core SIMD proposal pins them, so
a program's answers could differ ACROSS ENGINES. This lane probed before
touching anything, on the tail-call/funcref lanes' discipline
(hand-assembled modules, no external assembler), and the verdict came out
with an unusual shape: **the engines agree on everything probed, and the
tier still does not ship** — the blocker is the spec, not these engines,
and the census found nothing to land the ops into. The record and this
note are the deliverable; the tier stays reserved.

Records: `lab/results/relaxsimd.json` (acceptance, per-case bits, the
fused/unfused classifications, the delta leg, the std-gain census),
`lab/relaxsimd-probe.mjs` (the harness — re-run it to reproduce), this
note, and a measured paragraph added to the determinism law in
`docs/engine-matrix.md`.

## 1. What was probed, and on what

Reference machine: Apple M4 Pro (darwin arm64 25.2.0), Node `v26.15.0`
(V8 14.6, in-process `WebAssembly`, no flag) and `wasmtime 40.0.0`
(`wasmtime run` / `wasmtime compile`, no `-W` flags). Every case function
bakes its input vectors as `v128.const` immediates, applies one
instruction, stores the 16-byte result and returns its halves as two i64s
— so wasmtime recomputes each corner in its own fresh process (its CLI
cannot carry module memory across spawns, and cannot take v128 text
arguments), while node answers from the same functions in-process. A
case's answer is the two i64s' hex; the engines agree on a case iff the
hex strings match.

- **Acceptance**: all nineteen shipped relaxed opcodes validate and run
  default-on on both engines (the draft's `f32x4.relaxed_dot_bf16x8_add_f32x4`
  is not in the final proposal — the official instruction index,
  WebAssembly 3.0 2026-08-12, pins the shipped set at 0x100-0x113 and this
  probe follows it). The engines-matrix's yes/yes row was confirmed from
  the repo's own `features.ts` probe bytes and then per-opcode.
- **Behavior**: 110 relaxed corner cases plus 95 core-twin cases, each
  compared bit-exactly across both engines — 410 comparisons, every one
  identical. The corner families:
  - *swizzle*: identity; indices 16, 127 (the implementation-defined
    band), 128, 255 (spec-zeroed); a mixed tail.
  - *laneselect*: all-ones/all-zeros masks (spec-pinned) and mixed masks
    (0xAA/0x55/0xF0/0x0F/0x80/0x01 and a fully mixed byte run), on all
    four lane widths.
  - *trunc* x4: in-range; NaN; +1e30/-1e30; ±inf — signed and unsigned,
    f32x4 and f64x2.
  - *madd/nmadd* x4: ordinary exact operands; cancelling operands whose
    fused and unfused answers differ BY CONSTRUCTION (below); NaN in a;
    inf·0; -0 c.
  - *min/max* x4 (f32/f64, min/max): NaN in a; NaN in b; two different
    NaN payloads; the +0/-0 pair in both orders; the ±inf pair; ordinary.
  - *q15mulr*: the saturation corner (-32768 x -32768), min x max,
    max x max, ordinary, mixed lanes.
  - *dot* x2: in-range i7; b lanes with the high bit set (0x80, 0xFF);
    the pair-sum overflow corner; a mixed pattern; an accumulate-c.
- **Core twins** ride the same matrix for the amendment check (below):
  i8x16.swizzle, v128.bitselect, the four trunc_sat instructions,
  f32x4/f64x2 min/max/pmin/pmax, i16x8.q15mulr_sat_s.

## 2. The per-op verdicts

| relaxed instruction | V8 26.15.0 | wasmtime 40.0.0 | engines | relaxed == core twin |
| --- | --- | --- | --- | --- |
| i8x16.relaxed_swizzle | accepted | accepted | AGREE (6/6) | yes (6/6) |
| i8x16.relaxed_laneselect | accepted | accepted | AGREE (9/9) | yes (9/9) |
| i16x8.relaxed_laneselect | accepted | accepted | AGREE (5/5) | n/a |
| i32x4.relaxed_laneselect | accepted | accepted | AGREE (5/5) | n/a |
| i64x2.relaxed_laneselect | accepted | accepted | AGREE (5/5) | n/a |
| i32x4.relaxed_trunc_f32x4_s | accepted | accepted | AGREE (6/6) | yes (6/6) |
| i32x4.relaxed_trunc_f32x4_u | accepted | accepted | AGREE (5/5) | yes (5/5) |
| i32x4.relaxed_trunc_f64x2_s | accepted | accepted | AGREE (4/4) | yes (4/4) |
| i32x4.relaxed_trunc_f64x2_u | accepted | accepted | AGREE (4/4) | yes (4/4) |
| f32x4.relaxed_madd | accepted | accepted | AGREE (5/5) | n/a |
| f32x4.relaxed_nmadd | accepted | accepted | AGREE (5/5) | n/a |
| f64x2.relaxed_madd | accepted | accepted | AGREE (4/4) | n/a |
| f64x2.relaxed_nmadd | accepted | accepted | AGREE (5/5) | n/a |
| f32x4.relaxed_min | accepted | accepted | AGREE (7/7) | yes (7/7) |
| f32x4.relaxed_max | accepted | accepted | AGREE (7/7) | yes (7/7) |
| f64x2.relaxed_min | accepted | accepted | AGREE (7/7) | yes (7/7) |
| f64x2.relaxed_max | accepted | accepted | AGREE (7/7) | yes (7/7) |
| i16x8.relaxed_q15mulr_s | accepted | accepted | AGREE (5/5) | yes (5/5) |
| i16x8.relaxed_dot_i8x16_i7x16_s | accepted | accepted | AGREE (5/5) | n/a |
| i32x4.relaxed_dot_i8x16_i7x16_add_s | accepted | accepted | AGREE (5/5) | n/a |

How the freedoms actually resolved (both engines, identically, and equal
to the strict core sibling wherever one exists):

- swizzle's implementation-defined band: indices 16..127 answered **0**,
  like the spec-zeroed >=128 lanes — core swizzle's law.
- laneselect's mixed masks: plain **bitselect** semantics, like the core
  instruction.
- trunc: NaN answered **0**; +out-of-range answered **INT32_MAX** (the
  spec allows INT32_MIN here too); -out-of-range INT32_MIN; ±inf
  saturated like trunc_sat.
- min/max: **NaN propagates** (either operand's position), the ±0 pair
  answered **-0** for min and **+0** for max — exactly the law
  std/simd's wrappers document. (pmin/pmax, which keep their own pinned
  semantics, answered differently — `a` on NaN — as their definition
  says; that difference is the instruction's, not the engines'.)
- q15mulr's saturation corner (-32768 x -32768): **INT16_MAX**, not the
  INT16_MIN alternative.
- dot's high-bit corners: resolved identically on both engines; the
  overflow corner **wrapped** (not saturated).

## 3. The two findings the verdict rests on

**Finding 1 — the amendment reaches the DEFAULT tier.** The relaxed-SIMD
proposal did not only add opcodes; its spec change re-defined the CORE
`f32x4.min`/`f32x4.max`/`f64x2.min`/`f64x2.max` so that a NaN operand or
a +0/-0 pair returns an implementation-defined choice ("Relaxed min and
max", the proposal's Overview). Every engine shipping today ships that
amendment. rho's DEFAULT simd tier wraps those four instructions
(`f32x4Min`/`f32x4Max`/`f64x2Min`/`f64x2Max` in `packages/std/simd.rho`)
and documents the wasm NaN/zero law — which is now the engines' CHOICE,
not the spec's. On the two engines probed the choice lands exactly where
the documentation says (NaN propagates, min(-0,+0) = -0), so the
practical law holds here; but the tier table's "nothing else touches
results" sentence needed a measured caveat, which the engine-matrix doc
now carries. The honest framing: **the pillar survives on measured
engine behavior, not on a spec guarantee**, for these four wrappers on
today's engines.

**Finding 2 — madd's answer is a CPU fact, not an engine fact.** The
probe builds cancelling operands whose fused and unfused answers differ
by construction (f32: a = b = 1+2^-23, c = -(1+2^-23): fused answers
`0x34000001`, unfused `0x34000000`; an nmadd twin whose madd-tuned
operands land on a ties-to-even gets its own case, fused `-2^-46` vs
unfused `+0`; f64 the same at 2^-52/2^-104). Both engines answered the
**fused** bits on this machine — Apple silicon's `fmla`. The spec
permits either shape per environment ("the intermediate `a * b` is
rounded first ... or the entire expression evaluated with higher
precision"), so the same engine build on a CPU without an FMA pipeline
answers the other bits. Two agreeing engines on one CPU cannot make
relaxed_madd deterministic; the record shows the disagreement is
reachable without any spec violation.

## 4. The delta leg: no speed to chase, either

The one throughput lever the proposal adds over core SIMD is
relaxed_madd (two instructions -> one, two roundings -> one). The delta
leg times an f32x4 multiply-accumulate loop over 4M f32 lanes in node
under both spellings, interleaved min-of-9 with the house churn
re-check, with a trunc_sat vs relaxed_trunc pair as the no-delta
control:

| leg | min (ms) | ratio |
| --- | --- | --- |
| relaxed_madd loop | 0.928 | **1.28x vs mul+add** |
| core mul+add loop | 0.726 | 1 |
| relaxed_trunc loop | 0.581 | **1.00x vs trunc_sat** |
| core trunc_sat loop | 0.583 | 1 |

The madd spelling did not win on this machine — 1.28x slower, stable
across three runs at loadavg 9, 73 and 84 (churn guards green in all
three; only the within-record ratios are claims, per the machine law).
Whatever the microarchitectural reason (the serial fmla chain schedules
worse than the two-instruction form here), the conclusion for the tier
is the honest one: **there is no measured prize on the table**, the
trunc control confirms the rest of the family is a 1:1 swap, and the dot
pair's value would be against a scalar loop in a consumer that does not
exist.

## 5. The std-gain census: nothing to land the ops into

`record.std_gain` in the JSON carries the grep-verified facts:

- The ONLY V128 consumer in std is `packages/std/simd.rho` itself (its
  wrappers, all `#[cfg(simd)]`). Outside std: `examples/53-simd.rho` and
  three test programs.
- The cfg(simd)/cfg(not(simd)) PAIRS the capabilities page names —
  graphics/image's `copyRow16`/`addPrevRow16` and nn's kernels — are
  stage-8 platform-library units that are **not landed**. There is no
  std kernel today whose calls could move to a relaxed op.
- The capabilities page's E0213 story (`import std/simd` under a build
  without the `simd` feature) is about the existing surface, unchanged
  by this lane.

So reading (b) of the todo's verdict space — "engines agree on
everything std would use -> land the ops std's proven kernels can use" —
has an empty operand: there are no std kernels that would use them. The
GO branch's precondition (proven consumers) is unmet, independent of the
spec question.

## 6. The verdict: NO-GO — the tier stays reserved, the record is the landing

1. **Spec**: relaxed instructions are implementation-defined by law.
   The probe's own madd construction demonstrates two legal answers
   differing in the last bit; agreement between V8 and wasmtime on one
   CPU is an empirical fact, not a guarantee. The determinism law in
   `docs/engine-matrix.md` already names relaxed-simd as the standing
   example of a tier that gives up bit-identity — the probe confirmed it
   instead of disproving it.
2. **Consumers**: zero std kernels would clear a delta; the units the
   capabilities page names as simd consumers are not landed. Landing a
   tier with no consumer would be machinery without a user — the
   tail-call tier landed because the pipeline already had shapes that
   needed it.
3. **The not-to-do stands**: as a default, relaxed SIMD trades the
   pillar; as an opt-in tier it is unneeded today. `features.ts` keeps
   `relaxed-simd` in the reserved list, its probe keeps answering per
   engine, and a build can still DECLARE it (the manifest vocabulary and
   the `rho_abi` recording accept the name) — that machinery was already
   in place and is unchanged.

**The GO criteria, written down for the lane that revisits this** (each
is a precondition, and all four must hold):

1. A std (or project-level) kernel with a proven relaxed call — the
   stage-8 graphics/image and nn units are the natural first consumers,
   per the capabilities page's cfg(simd) pairs.
2. The ops the tier ships limited to those whose freedoms resolve
   identically across every engine in the parity sweep — today that is
   ALL of them but the madd family must still be documented as giving up
   bit-identity per the tier law (or excluded from the tier's std
   surface), and the per-op bit-exactness pinned across engines in the
   drivers the way this probe pins it.
3. An opt-in tier landing shaped like the tail-call precedent: the
   reserved row moves to a codegen tier in `features.ts`, `#[cfg]` gates
   the std arms, the off build stays byte-identical (pinned), and
   undeclared builds stay baseline-clean.
4. A quiet-machine re-take of the delta leg — if a future consumer needs
   madd for accuracy (single rounding) rather than speed, the rationale
   is accuracy, and the docs must say the answers may differ across
   engines and CPUs.

## 7. What is deliberately not here

- A Chrome behavior leg: the task named node's V8 and wasmtime 40; the
  browser row's behavior (same V8 family as node, plus Safari/Firefox)
  is unmeasured by this probe and stays unclaimed. The probe harness's
  module builder is engine-agnostic — the browser leg lands with the
  tier's GO, riding `tools/browser-contract.test.mjs`'s Chrome pool.
- Any change to `features.ts`, the emitter, or std: the reserved tier's
  registration, probe bytes and manifest vocabulary were already in
  place; this lane found no reason to move them.
- A claimcheck probe: the claims here are engine-behavior claims probed
  outside the rho pipeline (the funcref lane's precedent —
  `lab/results/funcref-probe.json`); no language claim changed, so the
  claim registry is untouched.
