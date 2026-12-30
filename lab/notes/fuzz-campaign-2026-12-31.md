# Fuzz campaign 2026-12-31 — the 0.1.0 cut's full seeded sweep

The release gate's `fuzz` row run to completion before the 0.1.0 cut, so cut
day re-runs only a short confirmation. The default window (`pnpm fuzz` =
`node tools/fuzz.mjs`, 4000 seeds from 1, all modes) was sliced into four
sequential 1000-seed ranges — never two at once, each under the
memory-bounded runner with its own named budget — so a crash could never
lose hours and every budget stayed named at the call site:

    python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 5400 -- \
      node tools/fuzz.mjs --mode all --start <N> --seeds 1000

Each slice rode lane load on a shared machine (findings are deterministic,
so a slice riding load stays valid); the slices themselves never overlapped.

## Slices

| slice | seeds | tree head | wall | peak process | peak tree | verdict |
|------:|:------------|:--------------|--------:|---------:|---------:|--------|
| 1 | 1–1000 | `fc29b16496ba` | 269.6 s | 715.8 MiB | 967.6 MiB | FUZZ OK |
| 2 | 1001–2000 | `1e65b878ab3b` | 262.1 s | 792.3 MiB | 1351.9 MiB | FUZZ OK |
| 3 | 2001–3000 | `1e65b878ab3b` | 273.7 s | 863.4 MiB | 1467.2 MiB | FUZZ OK |
| 4 | 3001–4000 | `1e65b878ab3b` | 261.7 s | 609.2 MiB | 742.8 MiB | FUZZ OK |

Total wall 1067 s (~17.8 min). Head notes: master moved once mid-campaign —
slice 1 rode `fc29b16496ba` (the lane's base); before slice 2 the lane
merged master (`1e65b878ab3b`, the lane-orphanadopt example adoption — no
compiler change), rebuilt clean (12.6 s, peak 2395.5 MiB process / 3130.7
MiB tree), and slices 2–4 rode the merged head. Master stayed at
`1e65b878ab3b` through the end, so the whole seed range reads clean against
a single current tree: the cut-day confirmation rides that same head.

## Findings

**None.** Across all 4000 seeds:

- zero fuzz failures (`tools/fuzz-fail/` never gained an entry — no
  compiler throw, no span-law violation, no nondeterministic stdout, no
  leak, no lost refusal, no formatter-AST drift);
- zero quarantines (`tools/fuzz-quarantine/` never gained an entry — no
  seed's child crossed its memory budget or wall);
- zero non-terminating runs abandoned, zero engine-boundary refusals;
- the formatter invariant legs (fmt∘fmt idempotence, never lose a comment,
  AST equality up to spans) held on every parseable program the campaign
  produced.

## GREEN tally (the four windows' summary lines, summed)

- 4000 seeds processed, 4626 programs executed, 833 cleanly rejected, 392
  mirror-checked, 0 non-terminating runs abandoned, 0 engine-boundary
  refusals, 0 quarantined (memory 0, timeout 0).
- Formatter: 3127 structural checks, semantic oracle 1440 compared / 751
  skipped (all skips: unchanged text, worker-isolated, quarantined=0,
  multi-file=0).
- Families (accepted / refused / auxiliary, summed): manifest 106 accepted
  / 108 refused (99 mutated, 0 differential, 25 compiled); surface 186 runs
  + 47 oom shapes; supply 116 replays + 464 lies; routes 38 accepted / 35
  refused (28 keyword pins, 5 ghost refusals, 15 compiled, 0 mutated entry
  misses, 0 mutated refusals); fmtgen 54 cases + 41 parse pins; smap 20
  maps / 298 entries (20 file-set equalities, 3 embedded decodes, 2
  determinism pins, 0 skips).

## Cut-day face

Re-run one short confirmation on the final tree (a single
`--start 1 --seeds 4000` window or one 1000-seed slice of it), expect the
same GREEN shape, and the gate's fuzz row is satisfied. No walls-ledger row
for this campaign — fuzz carries no timing record.
