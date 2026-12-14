# PERF-5 lane: temp-local coalescing, tap-loop unroll, push fast path (2026-12-15)

Branch `lane-perf5` (worktree), base 66c5d40a. Three levers landed; walls are
OWED — the machine ran at load 3.3-5.5 the whole session (threshold 1.5, see
wall-measurement-recipe.md), shared with other lanes, so every claim below is
an instruction-count / byte-count claim, not a wall claim.

## What landed

1. **`coalesce.ts` — IR-level temp-local coalescing** (runs after strength,
   before the balance verifier). Renames the dominated reads of write-once
   `loadLocal` copies onto their sources and deletes the copy when every read
   renamed; the forward scan descends nested bodies only when the source is
   written nowhere inside, vetoes at any write to the source, and never leaves
   the copy's own list (a copy inside an `if` branch does not dominate what
   follows). Non-heap operands only, so the RC balance domain is untouched;
   the verifier re-checks. Alongside it, the emitter's cleanup plan gained two
   folds: the while-condition producer (the last `condInstrs` instruction's
   value rides the stack into the branch's `eqz` — no `local.set`/`local.get`
   pair) and a chain fold (two producing instructions feeding one binop both
   defer, with an exact/commutative operand-order law).

2. **`unroll.ts` — counting-loop 2x unroll with amortized condition** (runs
   after the LCG rewrite, before rc-insert; lcgunroll's sibling with GROUP=2).
   The recognized shape (3-instruction `k < n` condition, +1 step at the body's
   end, flat scalar-or-element-get body, exact const start) becomes a group
   loop with both body copies under one condition and one `k += 2`, plus the
   verbatim tail for the 0-or-1 remainder. Both copies get FRESH destination
   locals — a shallow clone makes every temp multi-write and the downstream
   folds refuse it, which is precisely the +16.5% source-unroll amplification
   the attribution measured. Because the pass sits before hoist/strength, each
   copy's sites get their own address registers with the stride derived from
   the +2 step (delta = m*step*stride — strength.ts already handled non-unit
   strides); the tail's sites are correctly refused a register (its start sits
   behind the group loop; strength's domination law refuses) and run at most
   once. Clones deep-copy `args`/`pieces` arrays — a shallow clone once aliased
   the tail's receivers into copy 2's slots and the balance verifier caught it
   (E0900), which is the tripwire working as designed.

3. **Push fast path (emit.ts)** — `rho_array_push_b`/`push1_b`/`push8_b`/
   `push8f_b` sites with a borrowed receiver and a scalar value expand in
   place: the `len >= cap` check, the store, and the length bump; only a FULL
   array pays the call, and the grow path stays in the callee. The table is
   separate from ELEMENT_ACCESS on purpose (hoist/strength must never claim a
   header-mutating site). Two wasm facts the first drafts hit: an `if` block
   starts with an EMPTY operand frame (nothing can be parked across it — the
   branches re-load their header words), and a `store` needs both operands
   pushed (recv twice: once for the load, once parked for the store address).

4. **`irwalk.ts`** — the four passes' byte-identical walk helpers (writerOf,
   walkInstrs, subLists, collectWrites, scalarKind) in one module.

## Measured (op counts, from wasm2wat over the compiled kernels)

- fir tap loop: **36 ops/tap** (master 66c5d40a, matches the attribution) →
  **26** with coalescing alone → **20.5** with the unroll landed (41 ops per
  2-tap group: 5 cond + 2x6 get expansions + 2x5 mul/add/acc + 4 counter step
  + 4x4 address-register steps + br). The k+1 substitution temps the unroll
  adds are eaten by strength's DCE; the group loop's condition amortizes to
  2.5 ops/tap.
- fir module bytes: 4710 (master) → 4660 (+coalesce) → 4845 (+unroll) → 4941
  (+push expansions, 2 sites).
- Checksums bit-exact through every step: fir 4483884111405158, luma
  5266964821, mandel 99989452, fnv 4282374358021653509; `__rho_live_objects()`
  = 0 everywhere. The unroll preserves the exact op order, so f32 sums are
  bit-exact by construction.
- Bounds elision under the unroll: fir 6 renamed sites (2 per group copy +
  tail), luma 14 (the LCG set x5 unchanged + reduce gets x9) — every clone
  observes k values inside the original proof's interval (lcgunroll's law).
- gzip budget: base 122.58 KB (built at 66c5d40a in a scratch worktree) →
  125.47 KB with the lane. Cap bumped 123 -> 126 with the measured
  justification in site.test.mjs (the repo's established pattern); NOT silent.
- Probes: claimcheck GREEN=329 RED=0 (+2 new: opt/tap-unroll-fires — firing
  side must duplicate the body, +147 bytes measured, pinned 100;
  opt/push-inline-fires — correctness half only, no byte pin on purpose, the
  heap-valued refusal twin drags in different machinery). opt/forin-recognized's
  twin now uses a local bound so both sides unroll and the byte gap isolates
  elision+strength (214 measured, pinned 150). Fuzz: 4000 seeds OK.
- Tests: compiler 2495 pass / 0 fail (strength/bounds fingerprints updated to
  the new site counts, with comments); full workspace suite green; site tests
  green including the budget line.

## RC elision trio (2026-12-13 audit) — verified LANDED, nothing to add

- str.len borrow elision: `rho_str_len` is in rc.ts's BORROW_RECEIVER set
  (with the receiver-law comment) — runtime-clean probe `rc/string-len-loop-clean`.
- heap `==` borrow elision: the `rho_str_eq -> rho_str_eq_borrow` rename table
  and the borrowArgs rewrite (rc.ts:137/:968/:1268) — `rc/str-eq-loop-clean`.
- last-use move elision: the last-use move scan (rc.ts:765+) plus the
  dead-container drop (:576), with the loop-carried veto (:145) —
  `rc/build-loop-move-clean`, `rc/loop-carried-push-clean`.

## Owed

- Quiet-window walls for fir/luma/mandel/fnv per wall-measurement-recipe.md
  (`pnpm build && node lab/run.mjs --out results/lane-perf5.json`), only when
  load < 1.5. Expectation from the op counts, not a claim: the tap loop's
  instruction count fell 43% (36 -> 20.5/tap); the attribution's model put
  rust-shaped code at 19-28 ms vs rho's 45.7 — the honest band for fir after
  this lane is "meaningfully below 2.36x, exact number owed to the quiet
  window".
