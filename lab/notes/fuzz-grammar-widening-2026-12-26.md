# The fuzz grammar widening — the round-3 note's parked pair, landed between campaigns

Round 3 (`fuzz-round-2026-12-26-fuzz3.md`) ended with two grammar widenings
parked so that campaign's seed reproducibility held: the `okOr` bridge and
the vectorizer's offset-window shapes were outside the generated grammar,
so eighty thousand draws never touched either. This note lands both, in
`tools/fuzz.mjs` only — no compiler source changed. The widening ran
between campaigns, as that note required: the seeds' draws are the corpus,
and this change re-draws every old gen seed differently (a `--seeds 6
--mode gen` run exercises different programs than it did on master).
That is expected and fine NOW; the next campaign starts from the widened
grammar and its seed windows mean what they say again.

## What draws now

**The okOr family** — `genOkOrProgram`, 2 points beside `genOptMethodsProgram`
(the dispatcher's total stays 129; funded one point each from question,
resultMain, bounds and bytes, whose laws the new siblings share — the
funding note above `genProgram` names it). One program per draw:

- the bridge itself: `opt.okOr(err)?` inside a `-> Result[..]` fn — the
  cross-kind lift `checkTryExpr` refuses for a bare Option `?` — with one
  or two `?` steps and, when the error enum carries a payload variant, the
  payload-carrying early exit (`return Err(Fail.Deep(v))`) after the lift;
- the error type one per program: a string, or an enum with and without a
  payload variant (okOr's F is inferred at the argument, both spellings
  ride; no From impl is drawn, so F is always the fn's own error type);
- receivers from every source the checker types without help: a literal
  `Some`/`None`, a typed local, a `Map.get` (present key and absent), and a
  helper fn's answer (`half(n)` — `Some(n/2)` on even feeds, `None` on odd);
- the plain consumptions beside the lift: `unwrapOr`, `isErr`/`isOk`, a
  match naming the `Deep` payload arm;
- the same-kind Option `?` in its own `Option`-returning fn (the law a bare
  Option `?` under a Result return refuses), drawn beside the bridge.

`genOptMethodsProgram` gained an `okOrPlain` site (the in-scope Option
bridged without `?`, answered through `unwrapOr` and `isErr`).

**The offset-window family** — `genOffsetWindowProgram` (+ `emitOffsetBlock`),
2 points at the table's end. The vectorizer's offset admission
(`vec.ts`'s `siteBaseOf`): element sites indexed `base + counter` over a
loop-invariant base — a non-negative constant, a param-fed local, or a
length read off a dedicated array — beside the plain `arr[counter]` form
(one plain block drawn half the time), over Array and Bytes receivers:

- the map shape (i32 axpy/add/xor over `a` and `y`, the float twins with
  int-valued products so f32 lanes, the scalar tail and the mirror agree,
  the Bytes two-load xor and the in-place self xor);
- the reduction shape (`total += a[b0 + j] * y[b0 + j]` — the exact-order
  chain; Bytes refuse it and are drawn as maps only);
- the aliased two-array call (one array passed as both the written and the
  read param — the in-place same-base shape the alignment law keeps exact);
- provider-bound counters (`while j < c.len()` with `c` built to exactly n
  cells), an empty trip drawn ~12% of the time.

Fixed-array receivers are deliberately NOT drawn: a fixed array's runtime
index lowers to the member dispatch, whose admission is the exact counter
(vec.ts's fixed-array windows); an offset index there refuses (`operand
shape`, verified against the real compiler before the family was written),
so the drawn shape would be dead budget. No elide verdict is pinned on the
family: the bounds pass cannot prove an offset site (no cross-array length
relation exists in the drawn programs), and a future proof gaining that
ability must not trip a stale harness expectation — the mirror is the law
that matters here. Every program is mirror-checked (main()'s exact value,
i32 wrap and the byte mask included); every loop is trap-free and
terminating by construction (each receiver carries `base + n + 1` cells;
the counter steps +1 under the provider's length). Which way the
vectorizer decides per loop — the widened windows (verified live: f64x2 /
f32x4 / i32x4 maps at the offset sites, the i32 reduce, the Bytes i8x16
map, the aliased map) or a scalar refusal whose reason the remarks name
(`offset mismatch`, `offset alignment`, `alias`, `operand shape`) — the
source semantics are what the mirror pins, so a miscompile that changes
any covered element is a red even when the run stays clean.

The emission yardstick tracks all of it: three new `SURFACE_CHECKS` rows
("okOr bridge", "okOr ? lift", "offset window site").

## The smoke campaign

Unit smoke first (the focused generators driven directly, every source
compiled through the real pipeline and mirror-checked): 4,400 programs
clean (2,200 offset + 2,200 okOr draws; 0 rejected, 0 leaks, 0 mirror
mismatches). Four drawing bugs surfaced and were cured before the campaign
— all harness-side, none a compiler finding:

1. the map shape spelled `y` in its body and args but never pushed the
   helper's `y` param (E0218 arity + undefined-variable refusals);
2. the aliased float map could draw the `y`-variant body with no `y` param
   in scope (the aliased block now draws the constant form only, its read
   reading the written binding's own cell);
3. the okOr mirror counted the drawn error spelling's QUOTES — the
   spelling emits verbatim (`"gone"` is a 6-character JS string, rho's
   `e.len()` answers 4) — the mirror now parses the literal;
4. the plain block referenced the loop-scoped trip count (a
   ReferenceError, caught by `node --check` discipline and one seed's
   throw) — it draws its own.

A fifth, found through the yardstick itself: the new "offset window site"
check's regex required a 2+-character counter name (`[a-z]\w+`), so
`[b0 + j]` — the family's own spelling — reported 0 hits while 46 draws
fired over the window; the check now reads `[a-z]\w*`.

The campaign (seeded, batched, every leg exit 0, `tools/fuzz-fail/`
empty):

| leg | seeds | verdict |
| --- | --- | --- |
| gen, start 5,000,000 | 3,000 | OK (4,666 executed, 667 rejected, 1,854 mirror-checked) |
| full mix, start 7,000,000 | 1,500 | OK (1,731 executed, 356 rejected, 136 mirror-checked, 9 worker-isolated mut runs) |
| gen, start 2,147,483,000 (int32 edge) | 1,500 | OK (2,376 executed, 312 rejected, 935 mirror-checked) |
| gen, seeds 0 / −1 / 2,147,483,647 | 1 each | OK |

New-form hits over the 3,000-seed gen window (the emit-rate yardstick,
which drives `genProgram` with the same per-seed generators the gen mode
drives): 68 programs carry an okOr bridge (22.7/1000 — the family's own 46
draws plus the `okOrPlain` sites inside optMethods), 44 carry the `?`
lift, 46 carry an offset-window site (15.3/1000 — exactly the family's
2/129 table share).

## Verification

`pnpm install` and `pnpm build` clean on the lane; `node --test
tools/fuzz-seeded.test.mjs` — 26 tests, 26 pass: the harness's seeded
reproducibility pins (the same seeds twice print byte-identical summaries
times aside — determinism holds through the widened dispatcher) and the
`tools/fuzz-seeds/` replay fence over all fourteen graduated seeds, which
reads the seed files directly and so does not re-drive the generators.
The campaign's legs compiled and ran ~8,800 programs through the real
pipeline plus the unit smoke's 4,400. One real-bug candidate was
dismissed during the pre-writing probes: the probe harness's own mirror
arithmetic was wrong three times (a stale read-back expectation, a
forgotten overwrite, a miscounted cell) — each re-derived from the source
semantics and the compiled module agreed every time.

## Where things live

- The widening: `tools/fuzz.mjs` — `genOkOrProgram` (beside
  `genOptMethodsProgram`), `emitOffsetBlock` + `genOffsetWindowProgram`
  (after the bounds families), the dispatcher's re-funded table (total
  still 129), the three new yardstick rows, and the header/funding
  comments naming both families.
- The round record: this file — the only other change the widening lands.
