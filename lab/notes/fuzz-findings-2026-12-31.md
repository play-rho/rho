# Fuzz findings 2026-12-31 — the extended lane campaign (3200 seeds, clean)

An extended seeded campaign over fresh seed ranges, run on the `lane-fuzz`
worktree against current master. The default window (`--mode all`, which
draws every strategy — gen, expr, mut, stress, multi, extern, inflate,
async, surface, manifest, supply, routes, fmtgen, smap — by weighted draw)
plus one dedicated formatter window (`--mode fmtgen`, the
never-lose-a-comment and fmt∘fmt contract over comment-inserted generated
corpora). Every batch ran through the memory-bounded runner, serially, one
process at a time, with the lane's own registry
(`RHO_MEMWATCH_REGISTRY=$PWD/.memwatch-registry`):

    python3 tools/memwatch.py run --process-mib 2048 --tree-mib 4096 \
      --timeout 1800 -- node tools/fuzz.mjs --mode <mode> \
      --start <S> --seeds <N> --log <file>

Seed provenance: the earlier full campaign consumed 1–4000 and the release
gate's dry-run smoke consumed 9100000000–9100000149; this campaign starts
at 9200000000, above both, so no seed re-rides a consumed draw.

## Batches

| batch | mode | seeds | tree head | wall | peak process | peak tree | verdict |
|------:|:-----|:------------|:--------------|-------:|---------:|---------:|--------|
| 1 | all | 9200000000–9200000299 | `479dd457aeae` | 74.2 s | 550.8 MiB | 848.0 MiB | FUZZ OK |
| 2 | all | 9200000300–9200000599 | `479dd457aeae` | 71.2 s | 743.8 MiB | 817.3 MiB | FUZZ OK |
| 3 | all | 9200000600–9200000899 | `479dd457aeae` | 63.8 s | 345.3 MiB | 530.5 MiB | FUZZ OK |
| 4 | fmtgen | 9200000900–9200001199 | `479dd457aeae` | 0.4 s | 142.2 MiB | 142.2 MiB | FUZZ OK |
| 5 | all | 9200001200–9200001599 | `479dd457aeae` | 93.4 s | 466.7 MiB | 543.5 MiB | FUZZ OK |
| 6 | all | 9200001600–9200001999 | `479dd457aeae` | 93.9 s | 454.2 MiB | 514.5 MiB | FUZZ OK |
| 7 | all | 9200002000–9200002399 | `479dd457aeae` | 106.0 s | 704.6 MiB | 1163.7 MiB | FUZZ OK |
| 8 | all | 9200002400–9200002799 | `479dd457aeae` | 97.9 s | 630.9 MiB | 717.2 MiB | FUZZ OK |
| 9 | all | 9200002800–9200003199 | `14ea219fb549` | 93.1 s | 473.5 MiB | 627.3 MiB | FUZZ OK |

Total wall 693.9 s (~11.6 min). Head notes: batches 1–8 rode
`479dd457aeae` (the lane's master merge, itself including the
lane-eccov and lane-clireds landings); master then moved
(`14ea219fb549`, the lane-dogfood2 std adoption — std/json's overload-set
collapse, std/props + std/time's `charsCount()`, the memfoot retake), the
lane merged it, rebuilt clean (exit 0 under the runner), and batch 9 — the
confirmation window — rode the new head. Every batch's `rebuild` boundary
was observed: no quarantine, no budget breach, no kill.

## Findings

**None.** Across all 3200 seeds:

- zero fuzz failures (`tools/fuzz-fail/` never gained an entry — no
  compiler throw, no span-law violation, no nondeterministic stdout, no
  leak, no lost refusal, no formatter-AST drift);
- zero quarantines (`tools/fuzz-quarantine/` never gained an entry — no
  seed's child crossed its memory budget or wall; exit 137/124 never
  appeared);
- zero non-terminating runs abandoned, zero engine-boundary refusals;
- the formatter invariant legs held everywhere: fmt∘fmt idempotence, the
  never-lose-a-comment count, and AST equality up to spans on every
  parseable program the campaign produced (2 dedicated-window fmtgen
  comment-insertion cases plus the all-mode formatter legs).

## GREEN tally (the nine windows' summary lines, summed)

- 3200 seeds processed, 3328 programs executed, 639 cleanly rejected, 256
  mirror-checked, 0 non-terminating runs abandoned, 0 engine-boundary
  refusals, 0 quarantined (memory 0, timeout 0).
- Formatter: 2582 structural checks, semantic oracle 1003 compared / 566
  skipped (all skips: unchanged text, worker-isolated, quarantined=0,
  multi-file=0).
- Families (accepted / refused / auxiliary, summed): manifest 59 accepted
  / 87 refused; surface 133 runs + 34 oom shapes; supply 86 replays + 344
  lies; routes 33 accepted / 36 refused; fmtgen 326 cases + 235 parse
  pins; smap 9 maps / 101 entries (9 file-set equalities, 2 embedded
  decodes, 0 determinism pins, 0 skips).

No fixes landed — nothing to fix. The lane carries this note only; no
compiler, formatter or tool source moved.
