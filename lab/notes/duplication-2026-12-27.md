# Structural duplication — the two debts found on the 0.1.0 tree (2026-12-27)

> **Maintainer documentation.** This note records structural debts; it fixes
> nothing. Every reading below was taken on the release-prep worktree of
> `master` at `6cc8817a2` on 2026-12-27 by reading the named files and
> grepping the named call sites — line numbers and counts rot like any dated
> cell, so re-read before acting. Both debts are post-0.1.0 work: nothing
> here blocks the cut, and a consolidation landed before publication would
> grow the public surface in the window where every name becomes permanent
> API (the pre-publication window argument the owner-decision ledger makes
> for the dead-surface session runs in reverse here — shrinking duplicated
> private code is free before the cut, but the consolidation itself wants a
> design decision the owner schedules).

## Debt 1 — the 30-bit limb engine exists three times in std

The little-endian 30-bit-limb representation ("an `Array[i64]`, limb 0
lowest, every intermediate product inside i64") is implemented in three
places on this tree:

1. **`packages/std/src/bigint.rho` (527 lines) — the canonical, public
   engine.** The full operation family under `pub`: `fromI64`,
   `fromDecimalString`, `toDecimalString`, `toI64`, `add`, `sub`, `mul`,
   `compare`, `shl`, `shrRem`, `bitLen`, `divmodBig`, `pow2`,
   `divmodSmall`, `addOne`, `mulPow5`. Its header names the
   representation as the module's law.

2. **`packages/std/src/parse.rho` (the `bignum (30-bit)` section, lines
   254-438 on this tree, 11 private `fn`s) — the parser's own mini-engine**
   for `parseF64`'s exact slow path: `limbMask`, `bigTrim`, `bigIsZero`,
   `bigCmp`, `bigMulSmallAdd` (an in-place variant — note the sign: it
   mutates `a`, where bigint's ops allocate), `bigFrom`, `bigPow2`,
   `bigShl`, `bigShrSticky` (a sticky right shift the rounding law needs —
   no bigint counterpart), `bigSubInPlace`, `bigFromDigits`. The module
   already imports `std/bigint` and calls `bigint.bitLen` and
   `bigint.divmodBig` in the same float path, so it rides BOTH engines in
   one algorithm today. A concrete drift marker: this file's `limbMask`
   body spells the literal bare (`0x3FFFFFFF`), json's spells it
   type-suffixed (`0x3FFFFFFFi64`) — harmless, but exactly the kind of
   divergence duplication breeds.

3. **`packages/std/src/json/bignum.rho` (375 lines, the whole file) — the
   json module's private engine** behind `json/numbers.rho`'s
   `exactDecimalToDouble` slow path (the sibling files read its `fn`s bare
   — a directory module's own files need no import). Twenty-odd private
   fns, the large ones honest re-implementations: schoolbook `bigMul`,
   binary-exponentiation `bigPow5`, `bigAdd`/`bigSub`/`bigCompare`/
   `bigShiftLeft`/`bigToDecimal`/`bigDivmodSmall`/`bigFromDigits`/
   `bigMulSmallAdd` (an allocating variant). Exactly one operation
   delegates to the canonical engine: `bigDivmod` wraps
   `bigint.divmodBig`.

**`fmt.rho` is not a fourth copy — it is the model the other two should
migrate to.** The formatter's fixed-point float path rides `std/bigint`
wholly (47 `bigint.` call sites on this tree) through four thin private
wrappers (`bigPow5`, `bigToI64`, `bigIsOdd`, `roundRatio`), and its comment
states the design: the engine lives in std/bigint, a general unit other
callers use without paying for the formatter, and tree-shaking means an
integer-only program pulls none of it. Another lane's earlier survey named
fmt as a third engine; that consolidation has landed — the remaining
duplication is parse and json against bigint.

**Consolidation considerations (what a scheduling owner should weigh):**

- **The public-surface law is the blocker, not the mechanics.** The float
  paths need shapes bigint's `pub` family does not carry: the in-place
  `bigMulSmallAdd`, the sticky `bigShrSticky`, the round-even `roundRatio`
  (json's copy) — and fmt already needed `mulPow5`, `addOne`, `divmodBig`
  promoted to make its migration legal. Folding parse's and json's needs
  into std/bigint means either (a) publishing the helpers — every name
  becomes permanent API under the 0.x law and each needs doc comments, a
  repro and a probe — or (b) keeping them private in a shared home, which
  std's catalog model does not offer: every unit under `src/` is
  importable by user programs (`import "std/<unit>"`), so a shared
  "internals" unit is public the moment it exists. A third shape — each
  consumer importing std/bigint and carrying only its algorithm-specific
  helpers, the way fmt does — leaves the smallest residue: the true
  duplication left would be the handful of shapes no general engine should
  publish.
- **Binary size is a non-blocker.** The tree-shaker prunes at
  function granularity (a runtime helper is emitted only when the program
  can reach it), so consolidating onto bigint costs emitted bytes only for
  code the consumer's own path reaches anyway. fmt's comment already
  records this reasoning; a consolidation note should cite it rather than
  re-derive it. The real costs are compile-time (cross-unit edges lengthen
  the declaration graph) and verification.
- **Verification is the expensive leg.** Each engine's exactness is pinned
  separately today: parse's `parseF64` correctly-rounded pins, json's
  number-law pins (`tools/std-tests-fmt-parse.test.mjs` walks both
  families), fmt's decimal pins, bigint's own suite. One engine means one
  re-verified rounding story — the consolidation lands when all four
  families answer green against the shared implementation, byte-identical
  outputs included.
- **Whether std/bigint is the right home at all** is the owner's design
  call: it is the general-purpose unit (its header says so), the float
  paths are its heaviest internal consumers, and fmt's precedent argues
  yes; the counterargument is that `roundRatio`-class helpers are
  float-path machinery, not integer arithmetic, and belong beside their
  algorithm.

## Debt 2 — `daysInMonth` twice: std/time and std/toml

The month-length rule (4-100-400 leap for February, 30 for
April/June/September/November, 31 otherwise) is implemented twice:

- **`packages/std/src/time.rho` (`pub fn daysInMonth`, line 117 on this
  tree)** — the public calendar unit's spelling: delegates February to the
  published `isLeapYear`, and answers **0 for a month outside 1..12** (a
  documented law: "Days in a month; 0 for a month number outside 1..12").
  Its own `civilFromDays`/`daysFromCivil` pair and `Civil` validation call
  it.
- **`packages/std/src/toml/numbers.rho` (private `fn daysInMonth`, line
  388)** — the TOML datetime validator's spelling: the leap rule inlined
  (not even `isLeapYear` re-spelled — the predicate itself is duplicated a
  second time inside the February arm), and **no out-of-range answer**: the
  caller range-checks the month at the two-digits step, so the function's
  else-arm answers 31 unconditionally.

**Consolidation considerations:**

- **The semantics differ by one contract clause.** A shared function must
  pick the out-of-range behavior; time's 0 answer is the safe superset
  (toml's caller already guards, and an extra branch costs nothing
  measurable), so the natural move is toml importing `std/time` and
  dropping its private twin whole.
- **The import edge is the only structural cost.** `toml/numbers.rho`
  imports `hex`, `parse`, `text` today; adding `time` gives every TOML
  consumer a second unit in the declaration graph. Tree-shaking bounds the
  emitted size (the calendar functions not reached emit nothing), and the
  catalog already carries heavier edges (json's family imports bigint).
  The alternative home — a tiny shared calendar unit both import — buys
  nothing over std/time, which is already the calendar unit and already
  publishes the function under the exact name.
- **Verification is one suite leg.** time's `daysInMonth` is pinned by the
  time suite; toml's datetime validation (day > daysInMonth refusing with
  the TOML error) by the toml suite. The consolidation lands when toml's
  validator answers green against time's function — including the leap
  centuries the inline rule handles (1900/2000/2100-class pins, if the
  suite carries them, must stay green through the shared path).

## Suggested scheduling (for the owner; no lane proposed)

Both debts are pure refactors with pinned behavior — ideal post-0.1.0
minor-line work under the 0.x law. If only one is taken: debt 2 is an
afternoon (one import edge, one deleted twin, two suites green); debt 1 is
a design decision first (which helper shapes become public) and a
verification campaign second. Neither should ride the 0.1.0 cut: debt 1's
cleanest path (promoting helpers to `pub`) is exactly the class of
surface growth the pre-publication window makes free — but its acceptance
(re-verified exact rounding across four test families) is not a
release-gate leg, and a refactor that lands the week of the cut for no
functional gain trades cut stability for tidiness.
