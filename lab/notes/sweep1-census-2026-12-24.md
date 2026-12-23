# sweep1 census — 2026-12-24

The firing solution for todo item 124's sweep 1 (*Work records*): a
machine-checkable census of what the sweep will touch, ranked and
de-duplicated, so the sweep lane can execute mechanically. Produced by
`lab/sweep1-census.mjs` (committed beside this note); reproduce with:

```
node lab/sweep1-census.mjs            # every match line, worst-first
node lab/sweep1-census.mjs --counts   # ranking and tallies only
```

## The counting basis

A number without its basis is nothing. This is the basis, in full.

**Scope.** `spec/**`, `docs/**`, `lab/notes/**`, `tools/**`, `std/**`,
`tests/**`, `examples/**`, `packages/*/src/**`, `packages/*/test/**` —
2122 text files. Any path carrying `node_modules/`, `dist/`,
`.rho-cache/` or `backup/` is skipped (the dist rule covers the site's
generated bundle, `packages/site/dist`; no generated asset is tracked
under `packages/site/src`). Only the script's `TEXT_EXT` extensions are
read; zero files were skipped as non-text on this run. Root-level files
(`todo.md`, `CHANGELOG.md`, `AGENTS.md`, `README.md`) are outside the
scope, exactly as item 124's acceptance is written over
`packages/*/src`, `tools/`, `spec/`, `docs/`, `lab/notes/` and every
package's sources.

**Patterns** (each match counts; one regex pass per pattern per line):

| category | pattern | matches |
| --- | --- | --- |
| itemSpace | `/\bitems?\s+[0-9]+[a-z]?\b/gi` — "item 104", "items 65", "item 87b", "item 104's" | 383 |
| itemDash | `/\bitem-[0-9]+[a-z]?\b/gi` — "the item-63 capture law" | 70 |
| todoBare | `/\btodos?\s+[0-9]+\b/gi` — "todo 42's phases 2-3" | 55 |
| lanePlan | `/\blanes?\b/gi` hits on lines outside the vector sense (the line must not match the script's `VECTOR_LEXICON`, and the file must not match `VECTOR_FILES` — std/simd.rho, the compiler's vector/checker/wasm sources, the vector tests, tests/syntax/v128, spec/reference/types.md, the site's spec port) | 338 |
| phaseWave | `/\b(?:phases?|waves?)\s+[0-9]+\b/gi` — "phase 1", "wave 4" | 51 |
| waveNoun | lowercase `/\bwaves?\b/g` on lines not matching the script's `WAVE_LEXICON` — "the handle wave", "the wave gate" (the format spelling WAVE never matches) | 27 |
| notes | `/\b(?:TODO\|FIXME\|XXX\|HACK)\b/g` | 12 |
| narrSub | `/\b(?:previously\|used to\|no longer\|the old shape\|historically)\b/gi` | 216 |

Context figures, not counted in the total: `laneRaw` 1459 (every lane
word; the vector sense dominates), `laneHyph` 59 (`lane-` compounds —
the census test's own vocabulary). Reportable total: **1152 matches
over 392 of 2122 files**.

Every pattern is stated verbatim in the script's header; the lexicons
are stated there too. A range citation ("items 80–85") counts the
numbers each pattern spell catches — "items 80" yes, the en-dashed "85"
no. "Used to be" is one match of "used to". A line can serve several
categories; the per-line lists in the script's output carry the tags.

## Totals vs the 2026-12-22 counts

The 12-22 numbers (106 todo-item citations, 29 lane names, 35 "phase N"
+ 3 "wave", 10 TODO/FIXME) were taken by a census that left no script
and no doc in the tree — its basis is unrecorded — so this comparison
is by category, with this census's basis above doing the defining.

| category | 12-22 | 12-24 | reading |
| --- | --- | --- | --- |
| todo-item citations | 106 | 508 (383+70+55) | ~4.8x. Even on the narrowest spelling alone (itemSpace 383) the tree grew ~3.6x: the landings since 12-22 wrote their item pointers into law comments and test names as they went, exactly the shape item 124's Why names. |
| lane names | 29 | 338 lanePlan; 59 laneHyph | Not comparable head-on: 12-22's basis is unrecorded, and lanePlan still carries lawful non-planning lane words the lexicons cannot see (the keep class below, ~100 matches — hash arithmetic lanes, worker lanes, measurement-machine lanes). The true work-lane citation mass is ~235, and it is not 29 because the site's copy comments and lab/notes carried lane names the 12-22 count's spelling (laneHyph-like) missed. The laneHyph figure (59) is the closest narrow analogue. |
| "phase N" + "wave" | 35 + 3 | 51 phaseWave + 27 waveNoun | Of the 51: 8 are LAWFUL KEEP (the constprop join analysis's own algorithm phases; the webaudio signal phase), 43 are planning sense. waveNoun is a sense the 12-22 count likely sampled narrowly: 24 of 27 are "the handle wave" (item 81's work-batch noun) and "the wave gate". |
| TODO/FIXME | 10 | 12 matches / 10 lines | The same population. Five are one file's template slots, two lines are an audit's narration quoting the pattern, three sites are the lint/LSP stub template plus its test pin — triaged below. |

The narration category has no 12-22 baseline (216 matches); item 124's
sweep 1 deletes it by reading, and this census ranks where the reading
concentrates.

## The top 20 files, with the hand triage

Each counted line classified by reading it: **keep** — the line states
the law itself (the citation-free statement stays; a comment may say
the law without citing an item); **sweep** — pure pointer, work record,
lane framing or narration, deleted; **judgment** — a citation that also
carries the law: the sweep rewrites it to state the law where the
citation stood. Splits are per counted match.

| # | file | total | keep | sweep | judgment | the shape of the edit |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | packages/site/test/site.test.mjs | 47 | 0 | 31 | 16 | The compile-speed record comments ("measured on this lane's pre-merge tree… 76 records the composite", lane-tsrho85, browseseam90, browser-seams) are lane narration — deleted; the pin's own law (which record pins which byte count) restated plainly. |
| 2 | lab/notes/threads.md | 42 | 0 | 30 | 12 | The whole file is the threads tier's work record: "Phase 2 — landed" framing, todo item 20 pointers, lane narration deleted; the design laws and the probe's verdicts restated without the phase scaffolding. |
| 3 | packages/site/src/assets/i18n.ts | 23 | 0 | 23 | 0 | Pure lane comments (NAV2/DOCS50/DOCSIA/ABI52/SITEDOCS/SITECODE/SITEI18N/SITEPLACE/DOC/BENCHFLOW, en + zh mirrors): "appended as one contiguous block" is a commit record. Deleted. |
| 4 | packages/cli/src/glue.ts | 20 | 0 | 4 | 16 | "(item 80)"/"(item 53)" law comments → state the law (the host table, the debug carry, the release door); "the handle wave" → "the handle face"; two "no longer" narration lines. |
| 5 | packages/cli/src/cli.ts | 19 | 8 | 2 | 9 | keep: the test-runner worker lanes (`const lanes`, "the lane runs one file at a time") are code and worker sense, not work-lane names. judgment: the item 53/129/85 law comments. |
| 6 | docs/security-review.md | 18 | 0 | 0 | 18 | The review's citations ("Item 88 is the standing law", "item 79's collection kinds", "the item-80 test host", "item 125's thunks and item 126's adapters, both unlanded") restate laws — rewritten to name the law and the spec section, never the item. |
| 7 | std/hash.rho | 15 | 15 | 0 | 0 | XXH64's 64-bit hash lanes. Arithmetic sense the lexicon cannot see; nothing to sweep. |
| 8 | tools/fuzz.mjs | 14 | 10 | 0 | 4 | keep: the SIMD fuzz generator's lanes. judgment: the four failure strings ("formatted output no longer parses") reworded to the plain invariant ("must re-parse"). |
| 9 | tools/std-tests-crypto.test.mjs | 13 | 12 | 1 | 0 | keep: hash lane math. sweep: "(todo 54)" pointer. |
| 10 | lab/notes/legacy9.md | 11 | 0 | 9 | 2 | The legacy census's lane record: "the packages55 lane's tool was never committed", the TODO-census narration — deleted; the two findings that name laws restated. |
| 11 | std/checked.rho | 11 | 11 | 0 | 0 | The bignum mul's 16/32-bit lanes. Arithmetic sense. |
| 12 | tools/claims/optimizer.mjs | 11 | 0 | 10 | 1 | The perfcoal3/perf11/perf9 lane records and the "used to descend/fold/refuse/block/pay", "the old shape" narration — deleted; the one law (the fill group's private ownership) restated. |
| 13 | tools/std-tests-media.test.mjs | 11 | 5 | 2 | 4 | keep: the audio f32 lane sense. sweep: "(todo 54)". judgment: the item-107/item-103 twin pins and "used to violate/wrap" narration → the exactness law. |
| 14 | lab/notes/relaxsimd.md | 10 | 0 | 7 | 3 | The relaxed-SIMD probe's lane record ("This lane probed", "the funcref lane's precedent") — deleted; the determinism verdict and GO criteria restated as era evidence. |
| 15 | packages/compiler/src/abi.ts | 10 | 0 | 1 | 9 | "item 81's handle wave", "the item-130 storage law", "item 80's opaque references" → the laws under their own names; "while this lane was in flight" deleted. |
| 16 | packages/site/src/assets/guide-copy.ts | 10 | 0 | 6 | 4 | COMPPROFILE/DEBUG42/NAV2 lane comments deleted; "phase 1's backtraces, phase 2's instrumented build, phase 3's DAP adapter" → the surface's tiers stated as what exists. |
| 17 | spec/internals/pipeline.md | 10 | 1 | 5 | 4 | "### Item 96's emit shapes" header and the "*Landed 2026-12-23 (todo 96's…)" dated notes → the shapes stated, the landing narration deleted; "used to cancel/refuse" deleted. |
| 18 | lab/notes/escape-analysis.md | 9 | 0 | 7 | 2 | The prototype lane's record ("follow-up lane", "NOT built by that prototype lane", "in flight on another lane") — deleted; the qualification analysis's law restated. |
| 19 | lab/notes/optsurvey-2026-12-24.md | 9 | 0 | 7 | 2 | The survey lane's record ("this lane's deliverables", "lane-optsurvey @ 05e43203") — deleted; the standing law ("flag only sites where the in-repo rho language pays") restated in its right home. |
| 20 | packages/compiler/src/constprop.ts | 9 | 6 | 0 | 3 | keep: the join analysis's own Phase 1–4 comments are the algorithm's structure, not a work record. judgment: three "no longer holds/carries" lines → the present-tense rule. |

Below the top 20 the ranking continues in the same shapes; the script's
full output is the shopping list. The tail's notable clusters:
`escape.ts`/`escape.test.ts`/`vec.ts`/`vec.test.ts` (the item-99
widening's 24 named citations), `strpool-reach.test.ts`/
`emit-demand.test.ts` (item 125 slice-and-chunk pointers — see the
coordination note), the bundlers' `item 53` mode-law comments
(vite/webpack/esbuild plugins, register, embed), `boundary-fuzz.test.mjs`
and `capabilities*` (items 80/81/82), and `docs/engine-matrix.md`'s
"### Phase 4 — standardizing" scaffolding.

## The TODO/FIXME triage table

Twelve matches over ten lines, five files. Work-item / law-to-state /
delete, per item 124's clause.

| where | the note | triage |
| --- | --- | --- |
| lab/notes/walls-retake-2026-12-21.md.skeleton L6, L12, L19, L24, L28 (5) | "TODO — the quiet run's calibration reading…", the retake note's template slots | **Delete the file.** The template's slots are notes-to-self for a run the recipe (`lab/notes/wall-measurement-recipe.md`) and the committed retake records already define; a future retake clones the committed record shape, not a TODO skeleton. |
| lab/notes/legacy9.md L43–L44 (4) | "found no TODO/FIXME/XXX… the two `/// TODO: describe …` hits are the…" — the audit narrating its own census | **Delete with the record.** The lines are narration about an audit, not laws; the file's two real findings are the judgment rows of the ranking above. |
| packages/lsp/src/analysis/fixes.ts L331 (1) | the quickfix emits `` `/// TODO: describe ${kind} \`${name}\`.` `` | **Law-to-state (judgment).** The stub is the fix's own output law — a placeholder the user fills. Reword the token so the vocabulary leaves (`` `/// Describe ${kind} \`${name}\`.` ``) and state the placeholder law in the fix's comment. |
| packages/lsp/test/capabilities.test.ts L542 (1) | pins the stub text (`fixed.includes("/// TODO: describe fn \`area\`.")`) | **Moves with the fixes.ts rewording.** One line, same commit. |
| packages/compiler/src/lints.ts L499 (1) | `rho lint --fix` emits the same stub shape | **Law-to-state (judgment).** Same rewording as the LSP stub; the lint test pins move with it. |

Note for sweep 2's readers: the narration-marker category's biggest
keep class is user-facing diagnostic text ("it was moved into a closure
and is no longer usable here", E0208's message, pinned by
`closure.test.ts` five times) and test-failure phrasing ("the snippet no
longer shows"). These describe the current tree's behavior, not its
history — the sweep must not break the pinned strings; the triage marks
them keep or judgment, never blind deletes.

## The phase/wave split

| class | matches | where |
| --- | --- | --- |
| LAWFUL KEEP — the algorithm's or signal's own phases | 8 | constprop.ts 6 (the join analysis's Phase 1–4), webaudio phase 0 (cli/test/webaudio.test.mjs, std/tests/webaudio_api.rho) |
| planning sense — swept or rewritten | 43 | threads.md 23; the debugging surface's phases (guide-copy.ts 4); engine-matrix.md 3 ("What phase 1 answers", "### Phase 4 — standardizing"); the todo-phase pointers (claimcheck "todo 42's phases 2-3", claims/debug.mjs 2, checker.test, compiler index.ts, link.test, threads.test, parallel.test, playground project.test 2, site std/index.html, std-copy.ts 2 en+zh) |

waveNoun's 27: 24 are "the handle wave" (item 81's work-batch noun, in
glue.ts, abi.ts, capabilities.ts, checker/items.ts, wit.ts, abijson.ts,
walk.ts, split-layout.test.ts, the capabilities pages and docs, errors.md)
— rewritten to "the handle face"; 3 are site.test.mjs's "the wave gate
re-measures" — narration deleted.

## The lane residual that must NOT be swept

The lanePlan figure (338) still counts lawful lane words the lexicons
cannot mechanically separate, concentrated in: std/hash.rho (15, XXH64
lanes), std/checked.rho (11, bignum lanes), tools/std-tests-crypto.test.mjs
(12, hash lanes), tools/fuzz.mjs (10, SIMD fuzz lanes), cli.ts (8, the
test runner's worker lanes — code identifiers), bench-kernels.ts (7,
audio lanes), examples' audio i32 lanes (6), types.ts/vec.md/
opcode-coverage lane-type prose, and the measurement notes' "parallel
lanes on the machine" (arena, engines, optsurvey, escape-analysis,
typed-funcrefs — the machine's worker lanes, era evidence for the wall
records). ~100 matches. The sweep lane reads the line, not the count.

## The sweep lane's estimated commit shape

Five mechanical passes, each its own commit, each green, ordered so no
pass shares a file with an in-flight lane:

1. **std + examples arithmetic-lane audit** — a no-op pass: the census's
   keep class (hash.rho, checked.rho, the audio lanes) is confirmed
   lawful, the sweep touches nothing; its commit exists so the record
   shows the class was adjudicated, not missed.
2. **The compiler's law comments** (~200 item matches across
   packages/compiler/src and test): every "(item NN)" pointer rewritten
   to state the law — the item-99 widening family to its own names (the
   min-bound widening, the branch-select merge, the whole-value move),
   the item-63 layout/capture/element laws, item 129's unwind facts,
   item 130's storage laws, item 81's handle face. The rewrite
   dictionary below applies.
3. **The host packages' law comments** (~90 item matches: cli, runtime,
   register, vite/webpack/esbuild plugins, lsp, the tools' todo
   pointers): the item-53 mode law, the item-80 test host, the item-104
   runtime shape, the "(todo 54)"/"(todo 34)" suite headers.
4. **Documents and the site** (spec/, docs/, the site's copy and its
   spec port, i18n.ts, site.test.mjs): the citation prose to
   law-plus-section-anchor, the lane comments deleted, the engine
   matrix's phase scaffolding dropped, the dated "*Landed*" notes
   deleted. Regenerates the site's spec pages and the errors page.
5. **lab/notes work records + the TODO triage** (~235 lanePlan + 216
   narration + notes): the records' lane framing and landing narration
   deleted, their laws restated; the walls-retake skeleton deleted; the
   two stub templates reworded with their pins.

**The rewrite dictionary** (the judgment families, each a mechanical
substitution the pass applies): "the item-99 widening" → the widening's
own name per shape; "the item-63 capture/element/layout law" → the
capture-span law / the element boxing law / the inline-group layout
law; "(item 80)" → the opaque-handle law (or deleted where the
sentence already states it); "the handle wave" → "the handle face";
"item 53's precedence/detection law" → the mode law's own statement;
"(todo NN)" suite headers → the suite's law; "this lane's / the NN
lane" record comments → deleted.

## Coordination notes for the sweep lane

- Items 125 and 126 are in flight on other lanes; 24 + 5 citations
  point at them (`emit-demand.test.ts`, `strpool-reach.test.ts`,
  const-use.test.ts, security-review.md). Those files' pointer lines
  are rewritten only when the items land, or the pass breaks the
  lanes' diffs — order pass 2/3/4 after those merges, or leave the
  125/126 lines to the landing commits.
- The narration in user-facing diagnostic strings is pinned by tests
  (E0208's message five times in closure.test.ts, the slice-view
  messages in checker/env.ts) — judgment or keep, never blind delete.
- `lane` in cli.ts's test runner and the hash/SIMD lanes are code, not
  records; the banned vocabulary's `lane-` census test must be written
  against the hyphenated work-lane spelling only, or it reds the
  lawful class.
- The script and this note are the census; the sweep's own census test
  (item 124's narrow vocabulary) holds the result after the sweep.

## Verification

This lane touched nothing the suite reads: one script under `lab/` and
this note. `node --test tools/walls-retake.test.mjs` runs untouched and
green on the census tree (13/0).
