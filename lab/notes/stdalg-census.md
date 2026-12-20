# std-algorithms census — the super-linear sites that survive the prior landings

Lane-stdalg re-censused all 57 std units for super-linear shapes in the hot
paths after the earlier landings (the byte-cursor json parse, the big-match
find, the string-append amortization law). One site earned a fix; two more
carry measured growth curves and honest refuse verdicts. Kernels and the
committed numbers: `lab/stdalg/run.mjs` and `lab/results/stdalg.json`.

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

### Examined and kept: the per-call table/blob rebuilds (unicode, hyphen, case)

`unicode.isWideChar(c)` parses the ~19.5k-char wide-char blob into three
arrays on EVERY call — per character, ~25k ops per query (the kernel: 564
ms for 32k chars; one `columnWidth` call over the same 32k chars — the
table built once — answers in 1.6 ms, a 351x gap that grows only with the
constant). The same family: `unicode.nfd`/`nfc`/`graphemeStarts`/
`graphemeCount` rebuild their blobs per call, `case.upper`/`lower` rebuild
their 394/405-entry tables per call, `hyphen.hyphenate` materializes the
full pattern blob + bucket ends per WORD. Refused, honestly: rho 0.1 has
no aggregate constants (`ConstDecl`'s initializer is scalar-literal-only
by law, `packages/compiler/src/ast.ts`) and no module-level state, so no
function body can carry a table across calls. The fix is a compiler lever
(aggregate consts or lazy statics lowering to data segments), not a std
rewrite; the per-char `isWideChar` shape is the lever's headline witness.

### Examined and kept: ini's section/key scans (std/ini `findSection`/`findKey`)

Every `[section]` header runs `findSection`'s linear `rangeEq` walk over
the sections collected so far — O(S^2) per file, confirmed by the kernel's
slope (1.6x at S=200 rising to 3.4–3.5x per doubling by S=800..1600; 10.7
ms at S=1600). Realistic configs sit far below the knee (S=100 parses in
0.2 ms), and the fix that answers — a `Map[string]` first-position index
on the plan — needs a new plan field, which this lane's
function-bodies-only rule forbids. Recorded for a later lane that may
touch the struct; the insertion-order law (reopen merges to the FIRST
position) is exactly an insert-if-absent map.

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
per-call tables; inflate's table builds are once-per-block; csv, base64,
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
