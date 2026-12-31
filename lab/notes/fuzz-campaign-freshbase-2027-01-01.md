# Fuzz campaign 2027-01-01 — the post-perfcure fresh-base sweep

A fresh-seed campaign riding the tree that landed the day's big changes, all
of which postdate the previous campaign (seeds 9120000000–9120005999, zero
findings, `lab/notes/fuzz-campaign-freshbase-2026-12-31.md`): the guarded
inline enum repr (perfcure's new `dropFieldGuarded` IR op, the embedded-group
disposal laws, the swapped-operand guard fix), the Option niche repr, the
E-code renumber (~420 files), the capmove budget raise (131072 → 262144), and
the std breadth (eleven elementwise kernel rows, the nn training surface,
svd/eigh). This campaign rode **9130000000** upward — disjoint from every
recorded range (the default campaign's 1–4000, the release-gate smoke
9100000000–9100000149, the replay seed 9000002103, and the previous
campaign's 9120000000–9120005999) — on a fresh worktree at `f24159e23`
(master's core.builtins gate re-record).

Every window ran through the memory-bounded runner with its own named
budget, the registry exported from the worktree root:

    python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 900 -- \
      node tools/fuzz.mjs --mode all --start <N> --seeds 300

The focused windows rode the same command with `--mode <family>` over the
base window 9130000000–9130000299 — a different `--mode` is a different draw
sequence over the same seeds, so the focused legs explore facets the
proportional `all` draw samples thinly. The enum/Option-repr bias the lane
called for rides two focused windows: `multi` (one project in three carries
Option/Result in struct fields and enum payloads of both units, bare and
qualified ctor spellings mixed) and `gen` (the 129-point family table's
Option/Result faces — resultMain, ifLet/whileLet, optMethods, okOr, the `?`
chains — plus the classic soup's cfg-decorated `enum E { A, B(i32) }` decls,
the exact surface the guarded inline repr reshaped). The generator has no
weight or seed-class flags; a focused `--mode` window is the biasing
mechanism, as in the precedent.

## Windows

The `all` sweep: twenty 300-seed windows covering **9130000000–9130005999**
(6000 seeds), every one FUZZ OK. Walls ranged 66.8–93.9 s (1529.3 s total);
peaks stayed under 781.0 MiB process / 1092.6 MiB tree (window 15).

The focused windows (base window 9130000000–9130000299, 300 seeds each,
every one FUZZ OK):

| mode | wall | peak (proc/tree) | note |
|------|------:|------|------|
| multi | 83.2 s | 428.4 / 506.6 | the enum/Option payload bias; ran whole this time — the family's own 420 s time budget never fired, unlike the precedent's 214-then-resume split |
| gen | 74.5 s | 427.5 / 443.8 | the enum/Option grammar bias; 168 mirror-checked pins |
| stress | 96.9 s | 791.8 / 1277.7 | campaign's highest reading, still under half the named budget |
| extern | 107.3 s | 129.2 / 206.4 | |
| inflate | 130.5 s | 479.2 / 555.4 | |
| async | 56.8 s | 192.8 / 270.8 | |
| surface | 99.6 s | 176.6 / 252.1 | |
| supply | 242.6 s | 348.6 / 416.3 | heaviest focused wall |
| manifest | 7.2 s | 185.9 / 249.2 | |
| routes | 14.7 s | 203.1 / 267.9 | |
| fmtgen | 0.4 s | 102.0 / 102.0 | |
| smap | 18.1 s | 487.7 / 537.0 | |

(`expr` and `mut` have no focused window: the proportional `all` draw gives
them ~36% of its seeds — ~2160 seed windows across the sweep. `gen` did get
a focused window this time, as the enum/Option bias above names.)

## Tally

- **9600 seed windows** run (6000 all-mode + 3600 focused, 32 windows),
  **13382 programs executed**, 1368 cleanly rejected.
- **Findings: none.** `tools/fuzz-fail/` never gained an entry — no
  compiler throw, no span-law violation, no nondeterministic stdout, no
  leak, no lost refusal, no formatter drift (fmt∘fmt idempotence, never
  lose a comment, AST equality up to spans).
- **Quarantines: 0** (memory 0, timeout 0). **Runner breaches: 0** — every
  window exited 0; the campaign's highest readings (791.8 MiB process /
  1277.7 MiB tree, the focused stress window) sit far under the named
  4096/8192 budget.
- **Cures: none needed** — the campaign's commit is this record only.

One environment note for future lanes: `tools/fuzz.mjs` has no `--help`
flag — the parser reads only `--seeds/--start/--mode/--quiet/--fmt-sweep`,
and an unrecognized `--help` is silently ignored while the tool starts the
default 4000-seed campaign. A fresh worktree's first contact with the
fuzzer should read the flag-parsing block in the source, not `--help`; the
unintended default run this lane started was killed (SIGTERM) within its
first minute, before any window accounting was touched.

No walls-ledger row — fuzz carries no timing record.
