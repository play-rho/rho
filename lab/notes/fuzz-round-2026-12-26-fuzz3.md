# The 2026-12-26 fuzz round 3 — eighty thousand draws over the moved compiler, nothing found

A full seeded fuzz campaign over master tip (`e8f280e56`, the perfwin
offset-window merge), one branch, one worktree (`lane-fuzz3`, the
`worktrees/fuzz3` worktree). The first campaign round to ride the
compiler as it stood after the heavy autumn of lanes this note's
predecessor named as fresh surface: typed vectors, the vectorizer's
offset windows and guarded-loop admission (`vec.ts` grew ~1,500 lines
since round 2), the borrow-params pass with its padDefers replay veto
(`rcborrow.ts` +~380), `okOr` across its four layers, capability
inference, and the emit ordinal re-landing. The harness is
`tools/fuzz.mjs` unchanged since round 2's cure — every family round 2
described, the same oracles (never-throw, the span law, run-twice
determinism, leak-freedom, the formatter contract and its AST equality
and semantic re-run, the bounds-elision differential, the inflate
zlib-cross-check).

## The finding

None. Eighty thousand seventy-four seeded draws — thirty-three campaign
batches, one closing full-mix window, two cross-round confirmation
windows, fourteen interesting-seed draws — plus the formatter sweep, and
not one failure of any class: no compiler throw, no span-law
violation, no clean-reject of a mirrored program, no miscompile against
a JS mirror or the expr oracle, no elision-law break on either side of
the differential, no nondeterministic run, no leaked live objects, no
OOM-shape failure, no manifest/supply/routes differential disagreement,
no sourcemap law break, no formatter comment loss, no fmt∘fmt
non-idempotence, no AST change under the printer. `tools/fuzz-fail/`
stayed empty; every batch exited 0. Nothing graduated to
`tools/fuzz-seeds/` because nothing failed — the tracked corpus's
fourteen seeds replay green through the fence exactly as they stood.

## The campaigns

Three parallel lanes, disjoint seed windows, every batch its own
`--mode` or full-mix window (the full-mix mix: gen 15%, expr 18%, mut
18%, stress 7%, multi 9%, extern 6%, inflate 4%, async 5%, surface 5%,
manifest 5%, supply 3%, routes 2%, fmtgen 1.5%, smap 0.5%). Totals per
leg (seeds; verdicts from each batch's own summary line):

Full-mix windows — 43,000 campaign + 8,000 closing:

| window | seeds | verdict |
| --- | --- | --- |
| start 1 | 12,000 | OK (14,439 executed, 2,593 rejected, 1,119 mirror-checked) |
| start 100,000 | 10,000 | OK (12,041 executed, 2,243 rejected, 896 mirror-checked) |
| start 2,000,000 | 10,000 | OK (11,973 executed, 2,180 rejected, 881 mirror-checked) |
| start 987,654,321 | 8,000 | OK (10,083 executed, 1,692 rejected, 690 mirror-checked) |
| start 2,147,483,000 (int32 edge) | 3,000 | OK (3,849 executed, 601 rejected, 249 mirror-checked, 1 trapped run abandoned, OOB=1) |
| start 5,000,000 (closing) | 8,000 | OK (9,848 executed, 1,728 rejected, 713 mirror-checked) |

Per-mode deep legs over the fresh surface — 23,700:

| mode | seeds | verdict |
| --- | --- | --- |
| gen | 6,000 | OK (9,292 executed, 3,608 mirror-checked — the bounds shapes' mirrors and elision verdicts all held) |
| expr | 4,000 | OK (4,000 oracle programs, 2,756 formatter semantic comparisons, every exact-value pin held) |
| mut | 3,000 | OK (2,930 cleanly rejected, 11 executed, 390 parseable enough for the formatter contract) |
| stress | 1,500 | OK (2,714 executed, 143 rejected) |
| multi | 3,000 | OK (10,200 programs across projects, 2,175 formatter semantic comparisons) |
| async | 800 | OK |
| extern | 800 | OK (1,600 executed) |
| inflate | 800 | OK (1,600 executed, every damaged stream inside the unit's documented tags, zlib agreement where rho accepted) |
| surface | 800 | OK (657 runs + 143 oom shapes) |
| manifest | 1,000 | OK (514 accepted / 486 refused, 441 mutated, 149 compiled) |
| supply | 800 | OK (800 replays + 3,200 lies, every replay byte- and behavior-identical) |
| routes | 1,200 | OK (706 accepted / 494 refused, 391 keyword pins, 309 compiled) |
| fmtgen | 600 | OK (600 cases + 441 parse pins) |
| smap | 400 | OK (400 maps / 5,521 entries, 400 file-set equalities, 93 embedded decodes, 36 determinism pins) |

Interesting seeds — one draw each, all OK: 0, 2, 3, −1, −2147483648,
2147483647, 65535, 65536, 123456789, 424242, 1337, 999999999, 4194304,
524287 (seed 1 rides the start-1 window, so the duplicate draw was
dropped this round).

Cross-round confirmations — round 2's two preserved routes windows
replayed against the moved compiler: `--mode routes --start 100000
--seeds 3000` (OK — 1,704 accepted / 1,296 refused, 1,048 keyword pins,
738 compiled projects, byte for byte round 2's post-cure counters) and
`--mode routes --start 987654321 --seeds 3000` (OK — 1,735 accepted /
1,265 refused, 1,029 keyword pins, 738 compiled).

The formatter sweep: `--fmt-sweep` over the whole corpus — 269 sources
(examples/, demo/, std tests), 269 parsed and contract-checked, 0
failures.

Campaign sums: ~62,200 programs executed through the run oracles,
~14,500 cleanly rejected, ~8,150 mirror-checked bounds-shape programs,
~67,700 formatter structural checks, ~27,700 semantic re-run
comparisons, 1,351 fmtgen cases, 664 sourcemaps. Abandonments, both
counted honestly and neither a failure: one non-terminating mutant run
(the 1,200 ms budget in the start-1 window) and one defined OOB trap
(the int32-edge window's mutation family).

## Machine load notes

The campaign ran 09:46–09:59 CST on the 12-core M4 Pro while an
unrelated heavy leg drained (1-minute load ~15 at launch; the 5-minute
average fell 55 → ~20 across the run, from an earlier 75). Every
failure class the harness reports is deterministic — compile, run
twice, compare, format — so load cannot fabricate one; the only
wall-sensitive path (the mutant runner's 1,200 ms abandon budget) counts
its abandonments instead of failing. Wall seconds in the batch verdicts
(302 s for the start-1 12,000, 255–312 s for the other big windows,
three lanes sharing the machine) carry that load; the seeds' draws and
verdicts do not. Throughput rode at ~60 seeds/s per idle lane, ~40
shared three ways.

## Verification

`node --test tools/fuzz-seeded.test.mjs` — 26 tests, 26 pass: the
harness's seeded reproducibility pins (deterministic draws and verdicts
per family, byte-identical summaries times aside) and the
`tools/fuzz-seeds/` replay fence over all fourteen graduated seeds. No
compiler source changed in this round, so the compiler fast suite was
not re-run; the campaign itself compiled and ran ~62,000 programs
through the real pipeline.

## Coverage note for the next round

The gen grammar still has no family for `okOr` (the round-2 grammar
predates the method) and none for the vectorizer's offset-window shapes
beyond what the bounds families' admits carry — both are widening
candidates, not defects; the method's own four layers landed their pins
in the okOr lane, and the vectorizer's recognizer legs ride the perfwin
lane's harness. A future round that widens the grammar must do it
between campaigns, never mid-window: the seeds' draws are the corpus.

## Where things live

- The round record: this file (the only change the round lands — no
  harness cure, no compiler fix, no new graduates).
- The batch ledger, with every window's exit status and summary line:
  the campaign ran through a throwaway lane script; the durable record
  is the verdicts above, and any window replays with the commands as
  written (add `--seconds 1000000` to lift the default 420 s budget on
  the big windows).
