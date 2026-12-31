# Fuzz campaign 2026-12-31 — the fresh-base sweep (lane fuzzcamp)

A fresh-seed campaign disjoint from every prior window: the default campaign
had covered seeds 1–4000 (`lab/notes/fuzz-campaign-2026-12-31.md`), the
release-gate dry run smoked 9100000000–9100000149, and a single replay seed
rode 9000002103 (`lab/results/wide-literal-liftoff-ab.json`). This campaign
rode **9120000000** upward — no overlap with any of those — on the
`lane-fuzzcamp` worktree at `ffec3228a` (master's surface-record landing).

Every window ran through the memory-bounded runner with its own named
budget:

    python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 5400 -- \
      pnpm fuzz -- --mode all --start <N> --seeds 300

The focused windows rode the same command with `--mode <family>` over the
base window 9120000000–9120000299 — a different `--mode` is a different
draw sequence over the same seeds, so the focused legs explore facets the
proportional `all` draw samples thinly.

## Windows

The `all` sweep: twenty 300-seed windows covering **9120000000–9120005999**
(6000 seeds), every one FUZZ OK. Walls ranged 76–173 s; peaks stayed under
758.0 MiB process / 1357.8 MiB tree.

The focused windows (base window 9120000000–9120000299, 300 seeds each,
every one FUZZ OK):

| mode | wall | note |
|------|------:|------|
| stress | 247.5 s | heaviest window: 1357.8 MiB tree peak, still half the named budget |
| multi | 214 seeds in 421.4 s + resume `--start 9120000214 --seeds 86` in 27.6 s | the family's own 420 s time budget stopped the first run after 214 seeds — an orderly stop, never a breach; the resume completed the window |
| extern | 231.6 s | |
| inflate | 418.9 s | |
| async | 84.3 s | |
| surface | 397.0 s | |
| manifest | 15.7 s | |
| supply | 304.9 s | |
| routes | 20.5 s | |
| fmtgen | 0.5 s | |
| smap | 31.4 s | |

(`gen`, `expr` and `mut` have no focused window: the proportional `all`
draw gives them ~51% of its seeds — ~3000 seed windows across the sweep.)

## Tally

- **9300 seed windows** run (6000 all-mode + 3300 focused), **12796
  programs executed**, 1344 cleanly rejected.
- **Findings: none.** `tools/fuzz-fail/` never gained an entry — no
  compiler throw, no span-law violation, no nondeterministic stdout, no
  leak, no lost refusal, no formatter drift (fmt∘fmt idempotence, never
  lose a comment, AST equality up to spans).
- **Quarantines: 0** (memory 0, timeout 0). **Runner breaches: 0** — every
  window exited 0; the campaign's highest readings (758.0 MiB process /
  1357.8 MiB tree, the stress window) sit far under the named 4096/8192
  budget.
- **Cures: none needed** — the campaign's commits are this record only.

One environment note for future lanes: the fuzz's manifest family
dynamically imports `packages/cli/dist/manifest.js`, so a fresh worktree
needs the **full workspace build** (`pnpm build`), not the compiler package
alone — the compiler-only build fails every manifest-family seed with
`ERR_MODULE_NOT_FOUND` before seed 127 forces a stop (the false failures
that stopped the first attempt were exactly this, cleared by building and
rerunning the window from its start seed).

No walls-ledger row — fuzz carries no timing record.
