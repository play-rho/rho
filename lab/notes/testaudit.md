# testaudit — the coverage-audit standing lessons

The coverage-audit rounds walked the test suite's pinning surfaces end to
end (the diagnostics registry, the std boundary edges, the CLI refusals,
the formatter/fuzz invariants, the LSP on broken and on fixed code) and
cured what they found; the cures live in the suites they landed in. This
note keeps the rounds' standing lessons — the surfaces to pin and the
harness patterns that hold them — so the next audit starts from the map
instead of re-deriving it.

## The diagnostics registry (packages/compiler/src/diagnostics.ts)

Every registry row's reproducer compiles in `diagnostics-codes.test.ts`
and pins exactly its code, under the severity law (E refuses, W warns) —
a code with a repro carries its negative pin by construction. The
positive twins (the accepted spelling compiles) live in the phase suites
(the lexer/parser/checker tests compile the accepted shapes). The server
lints (W0004-W0007) pin where they fire, in the LSP suites
(`lints-inlays.test.ts`, `completion-insertion.test.ts`), with the
code-block contiguity law pinned beside. Three laws any registry change
must keep:

- The numbering law (`diagnostics-law.test.ts`) pins block contiguity and
  the next-code derivation — and the gap-free block check's own bounds
  must walk to the real allocations (the check once drifted behind the
  registry's growth while contiguity stayed enforced transitively).
- The example census (`diagnostics-examples.test.ts`): every row's
  `example` text must be raised VERBATIM by its primary reproducer or by
  a registered second reproducer, held to the severity law. A template's
  second voices are real surfaces — a different arm of the same raise
  site, a different name in the same template, a different project
  shape — and examples drift silently when a template outgrows its
  documented text; the census is what catches that.
- `rho --explain` walks every code (`diagnostic-links.test.mjs`), and
  docs/errors.md regenerates from the rows (`tools/errors-page.test.mjs`
  pins the freshness).

## The std boundary edges (std/tests/*.rho + tools/std-tests-*.test.mjs)

The harness pattern: cross each unit's `pub fn` list against its driver +
goldens + claimcheck probes + examples. The finding class is a pub fn
NOTHING compiles and runs — the classic edge grid (empty/single/boundary,
IEEE specials, i32/i64 MIN corners, hostile NUL/DEL bytes) is deep
exactly where a driver exists. The cure pattern: pin on the existing
driver file + golden, one line per law, no new harness. The rounds'
cured list is pinned in the drivers it names: math.round, bitset.has,
hyphen's bank surface, tex's measure/box/ink edges, geom.cubicBbox,
linalg.mat4Scaling, audio.toWavSamples, svg.pathStrokes,
design.fillPolyShader, and the zero-call pub fns of ini, omap, io
(overFill), webcodecs, webgl, hyphen (the mins), video (chromaSize) and
font (pathPoly). Report-only findings stay unpinned deliberately when the
same-law shape is already covered (negative indices riding the
past-the-end guards, domains the parser refuses before the function runs).

The rounds' second lesson is the input's provenance: a serializer's law
can assume what the parser guarantees, and a public enum's constructors
break that assumption — a constructed value (a computed NaN, a string the
parser would refuse) reaches the write path the parse side never feeds.
The pin pattern: the constructed inputs ride the same driver file beside
the parse-side pins, the law stated for what the constructors can make,
not for what parsing makes (json's non-finite floats are the landed
shape: the writer's arm and the driver's constructed cases pin the same
normalization the parse side holds).

## The CLI refusal legs (packages/cli/test)

Every command's accepted-flags text is cross-pinned against its parse
list and its help page (help.test.mjs's (a)-(e) laws). The value-flag
refusals are pinned per flag: --stack-budget bound, page constraints
(both shapes), --timeout non-negative, --diagnostics mode, --extern
missing module, --report/--compare/bench --baseline missing, --workers 0
and the no-threads module, the coverage pair law, the unknown-flag
closest-match, the `--`/`=`/duplicate-value laws, extra positionals, the
manifest field refusals, package's archive laws. The stdin laws (long
line, binary garbage, empty, lazy serving), the missing/unreadable-source
and write-error refusals, `rho --explain` over every code, the
exit-status window at both boundaries with trap parity
(`tools/wasmparity.test.mjs`) and the errors page freshness are all in
the same net. The discovery walk's readdir law is part of this net: a
directory the search cannot read is never silently empty — the
nothing-found refusal names the directories it skipped with their error
codes (the root-skid pin rides testrun.test.mjs), because a walk that
swallows the readdir error turns an unreadable directory into a silent
empty count. No unpinned refusal is known.

## The formatter and the fuzzer

fmt∘fmt idempotence and never-lose-a-comment ride `tools/fuzz.mjs` (its
--fmt-sweep carries both over all std sources); the fuzz-bug corpus's
shapes are pinned where they fire — the compound-assign shape
(bounds/slice-compound-assign + claimcheck), the SIMD window recovery
(checker suite), the numeral token merge (formatter suite, separator
set), the boundary-walk overflows (`nesting-limits.test.ts`);
`tools/fuzz-seeded.test.mjs` pins harness reproducibility. Two families
the fuzz grammar cannot generate have their own pins in
`format-deep-edges.test.ts`:

- Deep-but-legal nesting THROUGH the printer (the parser's refusal limit
  is pinned; the band below it needs its own pins): nested folds format
  stably and flatten canonically, the load-bearing group survives, a
  long chain wraps and stays idempotent at the wrapped shape.
- Comment text outside the ASCII band: placed astral/CJK/combining
  comments come back byte-exact; an unplaceable astral interior comment
  is reported (unplacedComments) with the source untouched byte-exact.

formatResult's safety net (the reparse + comment-multiset check) is
unreachable from input by design — a formatResult that returns malformed
text is itself the bug it guards against; the fuzz corpus exercises it
transitively only.

## The LSP

`lsp-negative.test.ts` pins the broken-code behavior: position mapping
past CRLF/EOF/astral boundaries, diagnostics republished after an
incremental fix edit, never-opened documents ignored, stale versions
ignored, missing params answering null (not error), outline/completion/
hover over a recovered broken parse. Every quick fix in fixes.ts has an
application test with its refusal twins (the tie and out-of-bar
negatives, the stale-diagnostic refusal, the cross-file no-fix shape).

## The compiler boundary edges

The grid's file and shape edges — empty/whitespace/comment-only files,
the parser depth limit per shape, circular imports self and
cross-boundary, BOM at start and mid-file, CRLF and lone CR — are pinned
in the phase suites (`lexer-edges.test.ts`, `nesting-limits.test.ts`,
`project-deps.test.ts`, `module-law-edges.test.ts`). The audits' addition
is the width axis beside the depth axis: identifier length and tuple
width are boundaries a depth pin never exercises, and the cure pattern is
the boundary-as-it-is pin — one program at the measured-healthy width
(the 4,000-character name triple and the 50-element tuple destructure in
`nesting-limits.test.ts`), compiled, run and leak-free, so a lowering
that goes quadratic or trips an engine limit reds it.

## Operational

- The compiler's SOAK leg (`stack-safety.test.ts`, filtered out of the
  fast suite) is the leg to watch on a fresh node: its deep pins live
  near the engine's main-thread stack, so a red there names the node
  before the tree.
- The spawn-heavy legs ride the load gate and skip with a named line on
  a saturated machine — a skip is a named line, never a silent one.
