# Comment diet 147 — disposition record

Lane branch `lane-comments147`, base master `225c1e05b`. This is the
audit trail for the editorial pass: every long comment block this lane
shortened, moved or deliberately kept, with where the displaced
normative text landed. The rule the pass worked under
(spec/style.md, "Doc comments and module headers"): a normative rule,
diagnostic contract or invariant displaced from a doc run lands in the
reference page that owns it — never disappears — while development
narration (stage markers, incident stories, catch stories) is simply
stated as the current fact or dropped, because the record of a rule is
the rule.

## The owning page

`spec/reference/stdlib.md` is new: one section per dieted std unit,
holding the deep material the unit docs now link instead of
re-deriving. Sections: std/text (index law, case-mapping mechanics,
ordering derivation, the RFC 3629 grammar enumeration, the incremental
decoder's state machine, the string limit, the UAX #14 curation with
the complete no-break guard inventories, edit-distance internals),
std/parallel (why the region, the deterministic split, the ring's futex
laws, capacity numbers and the measured crossover), std/simd (the
float/integer determinism boundary, the relaxed-SIMD corners and their
probe, the accelerated library arms with their measured speedups),
std/wasm (the reader's complete refused-shapes enumeration),
std/fmt (the exact one-rounding method, ties, sign laws, the
exponential derivation, the precision domain, roundHalfAway's
derivation), std/json (the storage-shape rationale, the string-key
spellings' stage history, depth), std/test (the ulp distance
derivation, the assert composition, the skip law's shape, the
storage), std/random (nextF64's exactness, Lemire rejection, the
all-zero state, the distribution constructions).

## Area (a) — std public docs

Ten module headers rewritten to the concise shape (summary, the
caller-facing laws a few lines at a time, one doc-tested example kept
byte-identical, links to the owning section):

| unit | header before → after | disposition |
| --- | --- | --- |
| std/text (mod.rho) | 242 → 100 | shortened; case mechanics, ordering derivation, UTF-8 grammar enumeration, decoder state machine, string limit, UAX #14 rule/guard lists, edit-distance DP moved to stdlib.md#stdtext; "since 1.7/1.8/1.9" stage markers restated as current facts |
| std/parallel | 173 → 145 | shortened; region rationale, split derivation, ring futex deadlock derivation, capacity numbers and measured crossover moved to stdlib.md#stdparallel |
| std/simd | 162 → 100 | shortened; determinism derivations, relaxed-SIMD corner detail, the library-arms inventory with measured numbers moved to stdlib.md#stdsimd |
| std/wasm | 156 → 153 | shortened (the fence dominates); the refused-shapes enumeration moved whole to stdlib.md#stdwasm |
| std/atomic | 152 → 127 | shortened; handoff/generation derivations now one clause pointing at stdlib.md's std/parallel section (the one home); protocol paragraph folded into the orderings it restated |
| std/fmt | 145 → 101 | shortened; the one-rounding method, tie cases, sign-law derivations, exponent derivation, precision domain moved to stdlib.md#stdfmt |
| std/regex (mod.rho) | 143 → 123 | shortened; NFA derivation, refusal whys, measured record and stamp bound moved to stdlib.md#stdregex; the subset and refusal tables kept (they are the grammar and the error contract) |
| std/json (mod.rho) | 130 → 109 | shortened; storage-shape rationale and the 1.1–1.5 stage narration moved to stdlib.md#stdjson as current facts |
| std/test | 134 → 113 | shortened; ulp derivation, assert composition, skip-law derivation, storage note moved to stdlib.md#stdtest; the message-law table kept whole (diagnostic contract) |
| std/random | 120 → 109 | shortened; output and distribution constructions moved to stdlib.md#stdrandom |

Kept untouched (contract walls in the diet's keep-shape; the invariant
they state is the unit's behavioral law and the header is its home):
std/bits (118-line header, the two bit orders and the reader/writer
laws), std/iter (113), and the mid-tier headers (hash, process, omap,
env, unicode, math, toml, memory, parse, time, bytesio, checked,
clock, net, future, log, bench, bigint, props, securerandom, io,
arrays, stream, error, sort, base64, fs, case and the submodule
headers) — surveyed, no stage markers or incident stories found; their
length is contract, not essay.

Mechanical consequence: the regex header's diet moved `expand`'s
manual-index loop, so `packages/std/lint-keeps.toml`'s recorded
position for `keep.regex-expand-replacement` follows it (259 → 239;
the lint gate refuses a stale entry). `rho lint` over the std unit
exits clean and the std package's lint test passes.

## Area (b) — rho-libs public docs

- web/src/webgpu.rho — the extern-surface enumeration (19 lines of
  per-function signatures restating each function's own doc) folded
  into the four-family summary; the COMPOSITION helper list tightened
  (6 → 5 lines); the trailing HOSTS paragraph (a second copy of the
  header's HOSTS WITHOUT THE GROUP section) deleted.
- web/src/webcodecs.rho, web/src/webgl.rho, web/src/serial.rho — the
  trailing HOSTS paragraph deleted in each (5, 5, 6 lines; the header
  section already states every fact).
- web/src/canvas.rho, web/src/webaudio.rho — the trailing HOSTS
  paragraph deleted after moving its one unique fact (which host binds
  what by default) into the header section.
- Kept: the binding law sections (error surfaces, replay laws,
  ownership rules, stated layouts) in the web units, and the whole
  headers of graphics (geom, image, pdf, design, tex, color, font,
  svg, linalg, hyphen), binary (protocol, inflate, codec, io), nn,
  xml, ini, collections (lru), csv, audio, video, decimal — surveyed
  for stage markers, incident stories and reviewer-facing prose; none
  found. Their length is binding contract, the shape the diet keeps.

Doc-coverage cure (the pin was red at the base commit, before this
lane's edits): 30 impl blocks carried their surface-split comment as
an inline `//` run, which a doc run's rules do not count, so
`tools/std-doc.test.mjs` reported empty cells for csv (CsvPlan),
graphics (color's Color/Rgba/LinearRgb/Oklab, font's Face/Path,
image's Mask/Rgba/BlendOp, linalg's Aabb/Frustum/Ray/Sphere, tex's
TexFont/Typeset/Breaks), audio (Clip x7, Y4m, Y4mSpec, WavData), web
(midi's Msg/Smf, webcodecs' Layout) and nn (Matrix x7). Each block's
organization comment became the impl's public doc run verbatim; the
"census" shorthand and one qualification-narration clause ("the free
`path*` names' prefix was qualification") restated as current facts.
The pin exits 5/5 — green for the first time on this tree.

## Area (c) — compiler pass headers

Minimal diffs, chosen outside the checker/emit/rc set a parallel lane
may touch:

- escape.ts — the DECLARED-LOCALS ceiling paragraph keeps the
  invariant (promotion's frame growth can push a module past the
  engines' function-local limit, so admission refuses at the ceiling
  and the refused candidate stays heap, byte-identical); the dated
  incident story ("the 2026-12-23 gate bug: 43,213 locals ... 72,021")
  is dropped. History: the incident's lesson is the ceiling law
  itself, which stays.
- vec.ts — the firing-law bullet states the two-parameter case as
  current fact ("so do two-parameter bodies") instead of narrating the
  refusal it widened ("the old alias refusal turned away"), and
  "every shape that fired before the widening" becomes "the build-law
  shapes".
- devirt-inter.ts — the dead-local drop keeps the quadratic shape and
  its measured depth-k figure; the catch story ("the big-match scaling
  pin caught") is dropped.

Kept: the invariant essays of the passes surveyed (escape's clauses
1–5 and the positional mirror, vec's trap-parity firing laws, hoist,
presize, tailrec, inline, unswitch, serial, incremental, lcgunroll,
bulkcopy, bounds, and everything under checker/, wasm/emit* and rc*)
— the invariant/ABI/why is exactly what the diet keeps, and the
perfnext-overlap files were left untouched entirely.

## Area (d) — LSP/CLI public options

Kept, after survey: the option and command docs are already in the
keep-shape. cli.ts's large blocks (the test-judging contract, the skip
scan) state diagnostic and exit contracts; glue.ts's 188-line header
is the JS boundary's value-mapping contract its consumers read;
server.ts's inline-mode note states what the env var selects, not
development history. No stage markers, incident stories or
reviewer-facing prose found. lsp/src/handlers.ts was not touched (a
parallel lane owns it).

## Area (e) — tools/demo roots

- demo/interop/npm-interop — the four `// version: 1.0.0` trailing
  comment lines removed (style guide: sources carry no version lines;
  a module's version is its manifest's). The teaching headers stay.
- Kept: the tools/ headers (fuzz, regression-flags, wasmparity,
  load-gate, prose-audit and the rest) — internal-register documents
  where the writing standard explicitly allows density, and the
  measurement provenance they carry (calibration bands, load guards,
  recorded crossovers) is evidence the diet keeps.

## Test-description renames

- checker.test.ts — `describe("unqualified None survives
  Option/Result field types (regression)")` drops the suffix; the
  block's "Regression:" comment states the rule instead.
- e2e.test.ts — the UTF-8 suite drops "(regression)" and its comment
  restates the boundary (EE/EF leads accept A0..BF because the
  surrogate exclusion binds the ED lead only) instead of narrating the
  wrongly-bound spelling and what it decoded.
- array-new.test.ts — "refuse with the tabulate fix" and "refuses with
  the aliasing fix" become the refusals themselves.
- The std and tests/ rho suites' labels were swept: the "fixed" hits
  are fixed-size arrays and fixed-point spellings (domain terms), the
  "no longer" hits are the behaviors under test — nothing renamed.

## Deliberately not touched

- checker/, wasm/emit*, rc* and every other perfnext-overlap file
  (no compiler edits there at all).
- lsp/src/handlers.ts, packages/resolver, packages/vscode and the
  projection sources (fix139/fix139b own them); no /// block there
  demanded the diet on this pass's survey.
- site copy, README prose, docs/ pages (146b owns them) — the only
  spec/ files this lane touched are spec/style.md (the diet's
  deliverable) and the new spec/reference/stdlib.md owner page; no
  existing spec/reference page was edited.
- The mid-tier std headers and the rho-libs contract walls listed
  above: editorial headroom went to the worst offenders first, and
  shortening without a rewrite risks exactly the normative loss the
  pass forbids. They remain candidates for a follow-up pass under the
  same rules.

## Verification (all on the lane, after the last edit)

- `rho doc` over every unit source in packages/std/src and
  packages/rho-libs (65 files): all render, zero failures.
- `rho fmt --check` over every touched .rho file (40): formatted,
  exit 0.
- `tools/std-doc.test.mjs`: 5/5 pass (red at the base commit; the
  impl-doc cure above is what turns it green).
- `tools/doc-links.test.mjs`: 4/4 pass. `tools/doc-examples.test.mjs`:
  pass (exit 0), every doc fence compiles, runs and ends leak-free.
- `rho test tests/std-docs`: 10/10 suites pass — the doc-example
  output pins hold byte-for-byte (no fence's computation changed).
- `packages/std` tests (lint, pack): 10/10 pass; `rho lint` over
  std/regex and the touched rho-libs projects (web, graphics, nn, csv,
  audio): clean, keeps honored.
- `packages/compiler` test:fast: 6058 pass / 0 fail (run after the
  pass-header edits); the three edited test files re-run green after
  the rename commit (array-new + e2e 186/186, checker 177/177);
  `tsc -b` exits 0.
- `tools/prose-audit.mjs`: byte-identical report to the base commit's
  (the audit's scope excludes source comments; the rewritten public
  docs introduce no banned vocabulary, and nothing else moved in its
  scope).
- Not run (out of the scoped contract): the full fast suite, the
  browser legs, the site build — the site renders std/rho-libs pages
  from `rho doc`'s generator, which this lane verified directly.
