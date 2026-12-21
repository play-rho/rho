# testaudit6 — the coverage audit round (lane-testaudit6, base 9de5d4ad)

Audit method: every diagnostics code's negative/positive pin, the std units'
API drivers against the classic edge grid, the CLI's flag refusals against
help.ts/cli.ts's accepted-flags text, the formatter/fuzz invariants against
the landed fuzz-bug corpus, and the LSP's behavior on broken code. Findings
first, then what this lane landed.

## 1. Diagnostics registry (packages/compiler/src/diagnostics.ts)

The census (`packages/compiler/test/diagnostics-codes.test.ts`) compiles every
registry row's reproducer and pins that it raises exactly its code, with the
severity law (E refuses, W warns). So every code WITH a repro has its negative
pin by construction: E0001-E0007, E0009, E0010, E0100, E0200-E0224, W0200-W0202,
W0207-W0213. Codes without a compile repro:

- E0900 (rc-balance-tripwire): `internal`, exempt — no rho program raises it.
- W0203-W0206 (the language server's lints): pinned where they fire, in
  packages/lsp/test/lints-inlays.test.ts (W0204/W0205/W0206 describe blocks)
  and completion-insertion.test.ts (W0203's describe block, including the
  negative — no lint on an underscore name — and the W0203..W0206 contiguity
  law both suites pin).

Positive twins (the accepted spelling compiles) live in the phase suites
(lexer/parser/checker tests compile the accepted shapes; e.g. checked-arith,
attributes, const-use, collection-literals). No code was found with neither
pin. Verdict: the diagnostics surface is fully pinned; nothing to land.

## 2. Std boundary edges (std/tests/*.rho + tools/std-tests-*.test.mjs)

The classic edge grid is deep where it exists: empty/single/boundary cases are
pinned per unit (sort, deque, pqueue, omap, bitset, json's empty containers,
csv, text, utf8feed's split grid, math_edge's IEEE specials and i32/i64 MIN
corners, parse_int's widths, inflate/deflate scale legs, hostile NUL/DEL legs
for json/csv/codec). The audit crossed each unit's `pub fn` list against its
driver + goldens + claimcheck probes + examples. Functions NOTHING compiles
and runs — the audit's real finding, landed by this lane:

- std/math.rho `round` (1751) — the away-from-zero half law, never driven.
- std/bitset.rho `has` (203) — the doc says one function under two names;
  only `test` was driven.
- std/hyphen.rho `blob`/`bucketEnds`/`exceptions`/`patternCount`/
  `exceptionCount` (97-149) — the pattern bank's own surface; only
  `hyphenate` was driven, so the bank's documented invariants (28 buckets,
  the last end == the blob's length, the counts) stood unpinned.
- std/tex.rho `spPerPt`/`spOf` (182/188), `charBox` (278), `glyphD` (1608) —
  THE MEASURE's quantum and its round-half-up, the codepoint box (the
  unmapped-cp zero-box law), and the ink's per-glyph path builder (the
  unmapped-cp empty-path law) all undriven; the whole-SVG byte pin only
  covers them transitively.
- std/geom.rho `cubicBbox` (462) — quadBbox/polyBbox were driven, the cubic
  hull box was not.
- std/linalg.rho `mat4Scaling` (1946) — translate/rotate/euler were driven,
  the scaling constructor was not.
- std/audio.rho `toWavSamples` (773) — `toWav` drives it transitively; the
  lane twin's own scale/truncate/clamp law and its EmptyBuffer refusal stood
  unobserved.
- std/svg.rho `pathStrokes` (656) — `pathPoly` (the closing twin) was driven;
  the open-ring walk and its `closed` flags were not.
- std/design.rho `fillPolyShader` (929) — fillPolyOnto/fillRegion/
  maskOntoShader were driven; the anti-aliased polygon-under-shader
  primitive was not.

Everything else checked has both signs pinned (checked sample: arrays, iter,
deque, pqueue, omap, lru, log, xml, regex, fmt, parse, codec, bytesio, base64,
hex, ini, csv, json, text, unicode, text_break, utf8feed, math, bits, checked,
decimal, bigint, sort, time, clock, random, hash, crypto, serial).

## 3. CLI refusal legs (packages/cli/test against cli.ts's accepted flags)

Every command's accepted-flags text is cross-pinned against its parse list and
its help page (help.test.mjs's (a)-(e) laws). The value-flag refusals are
pinned: --stack-budget bound, --initial-pages/--max-pages constraints (both
shapes), --timeout non-negative, --diagnostics mode, --extern missing module,
--report/--compare missing baseline, bench --baseline missing, --workers 0 and
the no-threads module (tools/threads.test.mjs), the coverage pair law, the
unknown-flag closest-match, `--`/`=`/duplicate-value laws, extra positionals,
the manifest refusals, package's archive laws. No unpinned refusal found.

## 4. Formatter/fuzz invariants

All five landed fuzz bugs are fixed and pinned: bug1's compound-assign shape
(bounds/slice-compound-assign + claimcheck), bug2's SIMD window recovery
(checker suite), bug3's numeral token merge (formatter suite, separator set),
bug4/bug5's boundary-walk overflows (nesting-limits.test.ts). The seeds/
minimized corpus is annotated; tools/fuzz-seeded.test.mjs pins harness
reproducibility and the segmentSpans canonicalizer regression. The fuzzer's
--fmt-sweep carries the fmt∘fmt + never-lose-a-comment invariant over all std
sources. Nothing to land.

## 5. LSP on invalid code

lsp-negative.test.ts pins position mapping past CRLF/EOF/astral boundaries,
diagnostics republished after an incremental fix edit, never-opened documents
ignored, stale versions ignored, missing params answering null (not error),
outline/completion/hover on a recovered broken parse, and the E0212 editor
surface. Nothing to land.

## Landed by this lane

Commit-per-group pins for the section-2 list, each riding its existing driver
file + golden: math.round (fmt-parse), bitset.has (core), hyphen's bank
consistency (tex), tex's MEASURE/box/ink edges (tex), geom.cubicBbox +
linalg.mat4Scaling (gfx/nn), audio.toWavSamples + svg.pathStrokes +
design.fillPolyShader (media/gfx). See the commits for what each pin proves.

## Modernization candidates (reported, not changed)

The examples are largely on the modern spellings — `?` rides 03-result,
69-json, 73-bytesio-format; `if let` rides 05-weak, 17, 41, 69, 73; `when`
guards ride 03/17/25/30/36; struct punning has its own 79; slice views have
75 and 74. The remaining pre-feature shapes, for a future lane:

1. The threads tier has NO example: `std/atomic` under `rho run --workers`
   appears nowhere under examples/ (its proofs live only in
   tests/language/workers-*.rho and tools/threads.test.mjs). An example
   project (a parallel checksum over a shared `atomic.regionBase()` region)
   would show the tier's whole story: `#[cfg(threads)]`, the region, the
   claim partition, `--workers`.
2. The i32/f64 receiver method-sugar seam (`x.abs()`, `x.clamp(lo, hi)`,
   `a.max(b)` resolving into std/math) is pinned by std/tests/math_edge.rho
   but never appears in any example — grep for `.abs(`/`.clamp(`/`.max(`
   over examples/*.rho answers nothing. examples/07-numbers.rho is the
   natural home.
3. Slice views outside the dedicated examples: only 74/75 spell `xs[a..b]`.
   Byte-walk loops that would read as views over a Bytes root:
   examples/51-audio-from-stdin.rho:19 (emit's `while i < b.len()` over
   `b[i]`), examples/64-heart-svg.rho and 46-picture-ppm.rho's row walks.
4. Manual index loops that are plain counting walks (`for i in 0..n` is
   current; `let mut i = 0; while i < n` is the pre-feature spelling) — the
   clearest: examples/projects/errgo/src/main.rho:69 (a copy loop that is
   `for x in xs` outright), examples/38-leaderboard.rho:101, examples/43-
   mlp-xor.rho:31, examples/projects/odds/src/comb.rho:24. The loop-carried
   walks (errgo's insertion sort k/j, 25-word-frequency's) are fine as they
   are — the index is the state.
