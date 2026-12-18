# i64↔TS boundary lane: the survey, the measurement, the decision (2026-12-17)

Branch `lane-i64ts`, base master 63ceeba1. Closes the roadmap's open decision
row "64-bit integers in JavaScript — bigint | number | pair of halves"
(the settled law is recorded in spec/roadmap.md §7).
Machine: Apple M4 Pro (Mac16,11), darwin arm64 25.2.0, **contended — load
6.8-7.8 across the whole session with parallel lanes compiling**, so every
number below is **PROVISIONAL** per `wall-measurement-recipe.md`; the
comparisons that matter are ratios measured inside ONE process on ONE
interleaving (A,B,A,B,...), which is what the table reports. The quiet
re-take is OWED like every other contended session's.

## 1. The survey: what the boundary does today

**The glue already passes BigInt straight through, and every d.ts flavor
already declares `bigint`.** Nothing in the artifact set converts.

- Scalar i64 parameters cross unconverted: the generated export call pushes
  the argument through untouched and the JS↔wasm i64 crossing produces a
  BigInt natively — `packages/cli/src/glue.ts:1899` (`callArgs.push(argN)`
  for scalars) and the result row `return ${call};` at `glue.ts:1943`.
- Validation is type-exact: `typeof v === "bigint"` plus the [-2^63, 2^63-1]
  range check — `glue.ts:1655` (generated check) and `glue.ts:229-230`
  (expected-phrase table). A `number` argument is a `TypeError` naming the
  parameter; there is no numeric coercion fallback.
- The raw flavor's d.ts maps i64 through `RHO_SCALAR_TS_TYPES.i64 = "bigint"`
  — `packages/compiler/src/abi.ts:284`, consumed by `rhoValueTsType`
  (`abi.ts:348-353`) — pinned in `packages/compiler/test/dts.test.ts:90,352`.
- The glue flavor's d.ts spells the same table on exports and imports —
  `glue.ts:1002,1008`; the raw flavor's import side spells it at
  `packages/compiler/src/dts.ts:402`.
- `Array[i64]` is `bigint[] | BigInt64Array` as a parameter and exactly
  `BigInt64Array` as a result — `RHO_ARRAY_TS_TYPES` at `abi.ts:323`. A
  plain-array parameter's ELEMENTS are each validated as bigints in range
  (`glue.ts:1802` with `SCALAR_CHECKS.i64`); the copy out is a `.slice()`
  into a fresh host-owned `BigInt64Array` (`glue.ts:1730`), or a zero-copy
  view of the same class under `[web.views]`.
- `Option[i64]` reads as `bigint | null` and a `Result` payload reads as a
  bigint — both ride the generic slot reader's `getBigInt64` row
  (`glue.ts:1722`) and the option/result walk (`glue.ts:1628-1640`).
- Extern imports: a pure-scalar extern (i64 included) gets NO wrapper —
  `needsImportWrapper` at `glue.ts:497-504` — so the host function receives
  the engine's own BigInt and must RETURN a BigInt; a number return makes
  the ENGINE throw (`TypeError: Cannot convert 7 to a BigInt`, probed
  live). The interfaces declare it: `"tick"(t: bigint): bigint`.

So the lane's product was never a code change: it is the pins that make the
bigint law non-regressable, the honest recipe in the docs, and the
measurement that closes the "would number be cheaper?" question.

## 2. The measurement (PROVISIONAL — contended machine, compare ratios)

Method: `lab/scratch/i64ts/bench.mjs`, run under node v26.15.0 (V8) and bun
1.3.13 (JSC, reports Node v24.3.0 compat). Module: `lab/scratch/i64ts/bignums.rho`
built with the real `rho build --lib` — the same code twice (i32/i64), so
each A/B isolates the width. Harness: 40 interleaved alternating batches,
first 8 discarded, MEDIAN batch reported; 200k iters/batch for the bare
ops, 50k for scalar calls, 1-2k for the 1000-element array ops; every op
re-runs in every round so all ops see the same contention weather. Raw
records: `lab/scratch/i64ts/node-run.txt`, `bun-run.txt`.

### Part A — the bare conversion ops (median ns/op)

| op | V8 | JSC |
| --- | ---: | ---: |
| number add (baseline) | 3.7 | 1.0 |
| bigint add (baseline) | 5.0 | 7.7 |
| `Number(bigint)` | 9.3 | 3.8 |
| `BigInt(number)` | 4.2 | 7.0 |
| guarded recipe `typeof n === "bigint" ? n : BigInt(n)` | 11.2 | 6.5 |
| guarded recipe `typeof v === "number" ? v : Number(v)` | 3.9 | 0.5 |

Single scalar conversions are single-digit nanoseconds on both engines; the
guarded number-side recipe is free where the value is already the wanted
type (the branch wins).

### Part A — bulk, 1000 elements (median ns per op, and per element)

| op | V8 ns/elem | JSC ns/elem |
| --- | ---: | ---: |
| `Int32Array.set(number[])` | 0.57 | 0.28 |
| `BigInt64Array.set(bigint[])` (plain-array source) | 11.3 | 8.3 |
| element loop `BigInt(numberArr[j])` into a view | 0.77 | 13.5 |
| read BigInt64Array, sum with `Number(...)` | 7.4 | 13.7 |
| read Int32Array, sum plain | 0.26 | 0.26 |
| read BigInt64Array, sum as bigint | 2.5 | 18.0 |

The bigint bulk paths cost single-digit-to-tens of ns per element — a
1000-element conversion is single-digit microseconds. `TypedArray.set`
itself refuses a wrong element type (`BigInt64Array.set(number[])` throws),
which is the boundary's honesty in the platform.

### Part B — the real boundary through the built module

| op | V8 ns/call | JSC ns/call |
| --- | ---: | ---: |
| glue add32(number, number) | 4.2 | 2.0 |
| glue add64(bigint, bigint) | 12.2 | 5.7 |
| ratio glue 64/32 | 2.9x | 2.8x |
| raw add32 | 4.2 | 1.8 |
| raw add64 | 5.3 | 5.8 |
| ratio raw 64/32 | 1.3x | 3.3x |
| raw add64 + `BigInt(1)`/`BigInt(2)` per call | 5.4 | 25.6 |
| glue add64 + `BigInt()` per call | 12.4 | 25.9 |
| glue sum32(Int32Array), 1000 elems | 406.6 | 409.0 |
| glue sum64(BigInt64Array), 1000 elems | 862.7 | 884.1 |
| ratio (typed-array arrays) | 2.1x | 2.2x |
| glue sum32(number[] plain) | 928.0 | 769.8 |
| glue sum64(bigint[] plain) | 16540.0 | 13700.2 |
| ratio (plain arrays) | 17.8x | 17.8x |

Reading the Part B numbers:

- **The crossing itself is cheap.** Raw i64 vs i32: ~1 ns on V8, ~4 ns on
  JSC. bigint-by-default adds NO conversion code at the boundary — the
  straight-through law is the zero-cost law.
- **The number-by-default alternative would ADD cost.** Converting at every
  call is what `number` would have to pay: `BigInt(x)` on params shows
  ~0.2 ns on V8 but ~20 ns per call on JSC (5.8 → 25.6 raw) — JSC's BigInt
  allocation is not elided when the value crosses into wasm. `Number(y)` on
  results is 3.8-9.3 ns per call. A silent-loss `number` ABI would pay that
  on EVERY call, for everyone, to save the few consumers who want numbers
  a one-line `Number(x)`.
- **Where it actually matters: bulk plain arrays, not the width.** The
  exact typed-array path is near-free (~0.5 ns/element delta over i32 —
  the `.set` of the same class is a copy). The plain `bigint[]` path costs
  ~15 ns/element extra on BOTH engines (validation walk + generic set) —
  17.8x the number[] path. The doc's advice therefore is: pass the exact
  `BigInt64Array` in hot paths; a plain `bigint[]` is convenience for
  small arrays, exactly as `number[]` is for i32.
- **The recipe is cheap.** Reading a BigInt64Array result back as numbers
  costs 7-14 ns/element — fine to pay only where numbers are actually
  needed, and an API that pre-converted would force it on everyone.

## 3. The decision: bigint by default — CONFIRMED, shipped as-is

Exactness wins (`echo64(2^63 - 1)` returning a rounded 9223372036854776000
is the bug class number would import), the engines give BigInt natively at
the crossing, and the conversion cost numbers say number-by-default would
not even buy speed at the boundary — it would spend conversions on every
call. `number` stays OUT; no opt-in export is shipped (the recipe
`BigInt(x)` / guarded `Number(y)` is one line at the edge; the guarded
recipes measured above are the cost of that line).

Changes shipped (zero ABI bump — the ABI, the glue and the d.ts generation
are untouched; the section's version stays v2):

- `packages/cli/test/lib-build.test.mjs` — one new test, "i64 types as
  bigint end-to-end": strict-tsc proof that a TS consumer passes BigInt and
  reads bigints back through the glue (scalars at both i64 extremes,
  `Array[i64]` as `BigInt64Array` and as plain `bigint[]`, and the extern
  direction typed by the generated `WideRhoImports` — the host receives a
  BigInt and answers one); a runtime round-trip of the same app through the
  real glue; and the NEGATIVE proof that a `number` argument on an i64
  parameter — and a number-returning extern host — are tsc ERRORS
  (TS2345/TS2322, number not assignable to bigint).
- `packages/site/src/interop/index.html` + `packages/site/src/assets/interop-copy.ts`
  (en AND zh, 1:1) — the i64 row now carries the law (a number argument is
  refused: tsc first, then a TypeError naming the parameter), the recipe
  (`BigInt(x)` in; `Number(y)` out, exact only while |y| ≤ 2^53-1), and the
  Array[i64] element compat note. The site test's fallback-parity law holds
  (HTML fallback == EN dictionary value).

## 4. The recipe (what the docs now say)

In, at the edge: `BigInt(x)` — or a bigint literal `42n`. Out: `Number(y)`
is exact only while |y| ≤ 2^53 − 1; guard it (`typeof y === "bigint" ?
Number(y) : y` is free when already a number) or stay in bigint when the
value can grow past 2^53 — wasm i64 arithmetic wraps mod 2^64, and bigint
is the only JS type that shows that wrap exactly (`add64(2^62, 2^62)` is
−2^63, not the silently-rounded 9223372036854776000).

Provenance (2026-12-18, layout lane): the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and per-lane result records — was removed from the tracked tree (555 files, 39% of it compiled artifacts) and is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`); the numbers above stay reproducible from that branch.
