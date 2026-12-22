# std-algorithms census — the super-linear sites that survive the prior landings

Lane-stdalg re-censused all 57 std units for super-linear shapes in the hot
paths after the earlier landings (the byte-cursor json parse, the big-match
find, the string-append amortization law). One site earned a fix; two more
carry measured growth curves and honest refuse verdicts. Kernels and the
committed numbers: `lab/stdalg/run.mjs` and `lab/results/stdalg.json`.
(The ordered-map landing later lifted the rule that kept ini's section
scan a keep — the plan gained a field — and the section index landed
under the same kernels; the ini section below carries the A/B.)

## Method

Unit-by-unit reads of every function with a loop, weighted by the call
frequency the lab kernels establish (json parse/walk and image decode are
the measured hot paths; fmt rides every println). The shapes searched for:
chained string self-rebinds (`x = a + x + b` where the accumulator is not
the sole owner — the KNOWN quadratic shape; a single self-rebind `x += a`
amortizes by the runtime's only-owner in-place grow law,
`packages/compiler/src/wasm/emit/strings.ts`), membership scans inside
loops where a Map answers, quadratic dedup/intersection, repeated
`.contains`/`.indexOf` per iteration, query strings rebuilt per lookup, and
sort-inside-loop. A python sweep cross-checked mechanically: every
self-rebind assignment whose left side reappears in its right side, every
nested-while function, every `Array.new()`/`.chars()`/blob-build inside a
loop body, every `contains(`/`indexOf(` call site. The W0210 keep list
(`std/lint-keeps.toml`) named the remaining manual-index loops and each was
read in place.

## What the census found

### Fixed: json's member sort (std/json `sortMembersInPlace`)

`closeMembers` runs on every object close during parse; it sorted the
member list with a stable insertion sort — O(m^2) shifts and key compares
per object, with the reverse-ordered member list a real document can carry
as the worst case. The body now keeps the insertion sort for the first 24
members (no allocation, its best case, the typical 1..6-member object's
path byte-for-byte) and hands larger lists to a natural bottom-up merge
sort: maximal non-descending runs, adjacent-run ping-pong merges, one
scratch copy. Both branches are stable under the same strict-`<` tie law,
so every input answers the same output array — the duplicate law (first
position, last value) then reads the identical sorted run.

The A/B (interleaved passes, best-of-8, Node V8, load 41 and 86 on the
~4-parallel-agent machine — two full runs answered the same ratios within
noise): the before-side's slope climbs the quadratic band (3.7x per
doubling at m=2048) while the after-side settles in the m·log m band
(2.06x), a 17x wall win at m=2048 and no regression at m=64 where the
merge branch first engages. Checksums agree per size across the A/B (the
runner gates on it) and the strict-ascending walk pins the order law
in-code.

| members | before (ms) | after (ms) | after/before | slope before / after |
|---:|---:|---:|---:|---|
| 64 | 1.58 | 1.36 | 0.86 | — |
| 128 | 3.42 | 2.43 | 0.71 | 2.17 / 1.79 |
| 256 | 7.32 | 3.13 | 0.43 | 2.14 / 1.29 |
| 512 | 23.09 | 4.69 | 0.20 | 3.15 / 1.50 |
| 1024 | 81.68 | 8.77 | 0.11 | 3.54 / 1.87 |
| 2048 | 296.65 | 18.09 | 0.061 | 3.63 / 2.06 |

(trial run, load 41; the committed record `lab/results/stdalg.json` is the
second run — same shape, 0.0587 at the top.)

Pins: `std/tests/json_api.rho`'s new ms1–ms6 lines hold the 30-member
reverse-ordered, duplicate-laden and already-sorted lists to byte-identical
canonical output (ms1 == ms3), the duplicate collapse (ms5: `{"a":3}`), the
single-member edge (ms4), and `get` over the closed large object (ms6);
the driver's goldens in `tools/std-tests-core.test.mjs` carry the exact
lines.

### Fixed after the aggregate-constants landing: the per-call table/blob rebuilds (unicode, hyphen, case)

The census refused this family "honestly": rho 0.1 had no aggregate
constants (`ConstDecl`'s initializer was scalar-literal-only by law) and no
module-level state, so no function body could carry a table across calls,
and the fix was named a compiler lever. The lever landed — a `const` whose
initializer is a literal (nested) or a constant expression folds once in
the checker and lowers to a static data segment below the heap start
(every mention reads the segment; an unused constant emits nothing) — and
the family converted:

- `std/unicode.rho` — the generated tables (`CCC`/`GCB`/`PICT`/`INCB`/
  `WIDE` ranges, `DECOMP`, `PAIRS`) are module constants now; the parse
  machinery that rebuilt them per call is gone. The wide kernel (32k
  characters through `unicode.isWideChar`, the census's headline witness)
  reads 1283 ms on the pre-conversion tree against 5.5 ms now, and the
  allocation working set drops from 6 recycled slots to 1 (`lab/stdalg/
  consts-ab.mjs`, best-of-8 interleaved, both sides gated on the same
  answer and leak-free).
- `std/case.rho` — `UP_KEYS`/`LOW_KEYS` and the four value strings are
  constants; the case kernel (32k characters through `upper` + `lower`)
  reads 2.03 ms against 1.61 ms, working set 17 → 15 slots: the two
  per-call table builds are the difference.
- `graphics/hyphen.rho` — `BUCKET_ENDS` is a constant behind the
  `bucketEnds()` accessor. The accessor micro: 15.92 ms → 1.66 ms over
  200k calls. The word kernel (`lab/stdalg/hyphen-ab.mjs`, 10 words
  per tick, best-of-8 interleaved): 120.8 µs per hyphenate call against
  88.5 µs, stable at 100/500/2000 ticks; the control kernel
  (`blob().chars()` alone, the blob staying a per-call string) is
  unchanged at ~12.7 ms, so the win is the table leaving the per-call
  allocation path, not the char build.

The census's original `isWideChar` numbers (564 ms for 32k chars, the
351x gap to one `columnWidth` call) were measured on an earlier tree;
the pre/post pair above re-measured both sides on the current compiler
under load (best pass of eight interleaved, so the ratio travels).

### Fixed: ini's section scan (the plan's section index)

The census examined and kept `findSection`'s per-header linear `rangeEq`
walk — O(S^2) per file, the before kernel's slope 1.6x at S=200 rising to
3.4–3.5x per doubling by S=800..1600, 10.7 ms at S=1600 — because the fix
that answers needed a new `IniPlan` field, which that lane's
function-bodies-only rule forbids. The ordered-map landing relaxed exactly that: the
plan now carries `secIndex`, a `Map[Bytes, i32]` the parser fills as it
goes (the name's bytes hashed once per header; the value the section's
FIRST position, so a reopen is insert-if-absent and the insertion-order
law is unchanged), and the per-header lookup is O(1). The A/B
(`lab/stdalg/run.mjs`'s inisec kernels, the before body resolving ini to
the pre-fix snapshot `lab/stdalg/before-ini.rho`, both sides gated on the
same section count, best pass of eight interleaved, load ~20):
10.97 ms → 0.83 ms at S=1600 (13.2x), 3.29 → 0.52 ms at S=800, the
before side's doubling slope 1.61/2.70/3.51/3.33 against the after side's
1.19/1.49/1.61/1.60 — the quadratic shape gone, the residue linear in
the document the parser already walks. The per-key scan `findKey` keeps
(sections hold a handful of keys; the census bounds stand).

### The smaller keeps, with their bounds

- `xml`'s per-tag attribute dedup — O(A^2) per tag, A realistically < 20;
  a per-tag Map allocates more than the scan costs at that size.
- `geom`'s scanline fill (`crossingsOf` per scanline + the per-line
  insertion sort) — O(H x E) total, the classic simple algorithm; the
  active-edge redesign risks the pinned fill/sort laws for a win only
  wide sparse paths would see. The W0210 keeps here are the same loops.
- `decimal.longDivide`'s trial-digit loop (up to 9 `mulSmall` allocations
  per quotient digit) — bounded by the 5-limb `Dec`, ~17k ops worst case
  per division.
- `omap.omapInsert`'s array rebuild — O(n) copy per insert, but the
  persistent surface law (the old map stays valid) is the design.
- `lru`'s O(n) eviction scan — documented in the unit's own eviction law.
- fmt's float path (`mulPow5` linear in p, `gePow10` corrections) —
  bounded by the f64 domain; only extreme exponents pay more than ~20
  multiplications.
- json's `memberCount`/`get` linear member walks — inherent to the
  array-of-members tree; a key-index per object would change the parse
  shape for no kernel-visible win (the lab json kernel's objects carry
  1..6 members).

### Shapes the census found CLEAN

The string-append sites ride the amortized sole-owner grow law (no chained
self-rebind survives anywhere in std — the mechanical sweep found none);
text's split/replace/search family materializes `.chars()` once per call;
the search family's naive O(n*m) scans are the documented deliberate
choice ("plenty for the text sizes rho programs handle", std/text.rho);
sort.rho is a stable merge; unicode's lookups are binary searches over
the static constant tables (the per-call rebuilds are gone, see above);
inflate's table builds are once-per-block; csv, base64,
hex, crypto, hash, codec, bytesio, the utf8 feed state machine, dsp, nn,
image's pixel loops, svg/pdf/font per-glyph walks are linear in their
inputs.

## Files

- `std/json.rho` — the hybrid `sortMembersInPlace` (the one std change).
- `std/tests/json_api.rho` + `tools/std-tests-core.test.mjs` — the pins.
- `lab/stdalg/run.mjs` — the three kernels' generator/runner; the A/B
  resolves std/json to `lab/stdalg/before-json.rho` (the pre-fix
  snapshot) or the current tree per kernel variant.
- `lab/stdalg/before-json.rho` — the pre-fix json.rho the A/B compiles
  against (a byte copy of the fork point's file, kept so the before side
  stays compilable after the lane merges).
- `lab/results/stdalg.json` — the committed record.

The aggregate-constants additions:

- `std/case.rho`, `std/unicode.rho`, `packages/rho-libs/graphics/hyphen.rho`
  — the per-call tables became constants (the parse machinery the
  regeneration deleted is where the census's refused verdicts sat).
- `lab/stdalg/consts-ab.mjs` — the wide/case/hyphen A/B runner (resolves
  the three units to the pre-conversion snapshots or the current tree per
  variant; wall is best-of-8 interleaved, allocation working set from the
  alloc-log build).
- `lab/stdalg/hyphen-ab.mjs` — the focused hyphen word kernel at three
  call counts, plus the accessor micro.
- `lab/stdalg/before-unicode.rho`, `before-case.rho`, `before-hyphen.rho`
  — the pre-conversion snapshots the A/B compiles against (byte copies of
  the fork point's files).
