# The work-records census

The census of the tree's work-record mass, taken to plan the cleanup
pass's work-records sweep: a machine-checkable count of what the sweep
would touch, ranked and de-duplicated. Produced by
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
read. Root-level files (`todo.md`, `CHANGELOG.md`, `AGENTS.md`,
`README.md`) are outside the scope — the sweep's acceptance is written
over `packages/*/src`, `tools/`, `spec/`, `docs/`, `lab/notes/` and
every package's sources.

**Patterns** (each match counts; one regex pass per pattern per line;
the tally below is the pre-sweep tree):

| category | pattern | matches |
| --- | --- | --- |
| itemSpace | `/\bitems?\s+[0-9]+[a-z]?\b/gi` — an "item NN" pointer, bare or suffixed or possessive | 383 |
| itemDash | `/\bitem-[0-9]+[a-z]?\b/gi` — "the item-NN capture law" | 70 |
| todoBare | `/\btodos?\s+[0-9]+\b/gi` — "todo NN's phases" | 55 |
| lanePlan | `/\blanes?\b/gi` hits on lines outside the vector sense (the line must not match the script's `VECTOR_LEXICON`, and the file must not match `VECTOR_FILES` — std/simd.rho, the compiler's vector/checker/wasm sources, the vector tests, tests/syntax/v128, spec/reference/types.md, the site's spec port) | 338 |
| phaseWave | `/\b(?:phases?|waves?)\s+[0-9]+\b/gi` — "phase 1", "wave 4" | 51 |
| waveNoun | lowercase `/\bwaves?\b/g` on lines not matching the script's `WAVE_LEXICON` — "the handle wave", "the wave gate" (the format spelling WAVE never matches) | 27 |
| notes | the uppercase work-marker token family, word-bounded (stated verbatim in the script's header) | 12 |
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

## The census reader's laws

The counts are a shopping list, never the verdict — the reader reads
the line, and these are the classes the lexicons cannot mechanically
separate:

- **Arithmetic and signal lanes are lawful.** std/hash.rho's XXH64
  lanes, std/checked.rho's bignum mul lanes, the crypto tests' hash
  lanes, the SIMD fuzz generator's lanes, the bench kernels' audio
  lanes, examples' audio i32 lanes, and types.ts/vec.md/opcode-coverage's
  lane-type prose are the vector/arithmetic sense.
- **Worker and machine lanes are lawful.** cli.ts's test-runner worker
  lanes (`const lanes`, "the lane runs one file at a time") are code,
  and the measurement notes' "parallel lanes on the machine" /
  "10-lane machine" / "lanes ran concurrently" are the load context the
  wall records' law requires.
- **An algorithm's own phases are lawful.** constprop's join analysis
  spells Phase 1–4 as the algorithm's structure; the webaudio signal
  phase is the signal's. Planning-sense "phase N" scaffolding is not.
- **User-facing narration is pinned, never blind-deleted.** Diagnostic
  strings ("it was moved into a closure and is no longer usable here",
  E0208's message) and test-failure phrasing ("the snippet no longer
  shows") describe the current tree's behavior, not its history — the
  pins hold the strings.
- **The `lane-` census vocabulary is the hyphenated work-lane spelling
  only.** The bare word's lawful classes above would red under a looser
  spelling.

## Where the sweep's result is held

The script and this note are the census; the cleanup pass's own census
test holds the swept tree's result after the sweep.
