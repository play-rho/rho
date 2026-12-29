# Fuzz campaign findings — 2026-12-30 (lane replay range 9100000000+)

Scratch listing for the seeded fuzz campaign against master `3019edfd5` (the cured tree of
2026-12-30). The cures write their own law; this file only records what the fuzzer caught,
in minimized form, with replay commands. Seeds are consumed as follows: probe window
`9150000000..9150000059` (60 seeds, green), campaign windows `9100000000..9100001064`
and `9100001065..9100001999` (the full 2000-seed range). None of these overlap the
prior campaigns' ranges (`9000002xxx`,
`9100010000..9100010299`, the latter green on 2026-12-28 per `2734f2f04`).

## Campaign shape

- Tool: `tools/fuzz.mjs` via `pnpm fuzz` (memwatch-wrapped, 900 s runner wall per window,
  driver budget `--seconds 840`, per-child 2048 MiB / 30 s as the script names them).
- Command per window: `RHO_MEMWATCH_REGISTRY=$PWD/.memwatch-registry pnpm fuzz -- --mode all --start <S> --seeds <N> --seconds 840 --log <log>`.
- Machine: 12-core M-series, 24 GiB; the campaign rode a loaded machine
  (loadavg ~15 on 12 cores, other lanes active), which matters for the stall finding below.
- Build: `pnpm build` clean before the campaign.

Results per window:

| window | seeds | wall | peak process / tree | failures |
|---|---|---|---|---|
| probe (`--start 9150000000 --seeds 60`) | 60 | 14.7 s | 333.4 MiB / 411.2 MiB | 0 |
| 1 (`--start 9100000000 --seeds 2000 --seconds 840`) | 1065 (driver budget stop) | 890.8 s | 681.3 MiB / 778.2 MiB | 10 fail lines on 9 distinct seeds (7 gen + 2 stall) |
| 2 (`--start 9100001065 --seeds 935`, `FUZZ_FAIL_CAP=1000`) | 935 (full range `9100001065..9100001999` consumed) | 231.1 s | 595.0 MiB / 639.9 MiB | 4 (all gen, finding A) |

The 2000-seed campaign is fully consumed (`9100000000..9100001999`): 13 distinct failing
seeds, all in the two bounds findings below plus the two non-reproducing stall legs.
No runner breach (no exit 137/124), no quarantine records in either window: every red
below is a compiler-verdict red, not a watchdog kill.

## Finding A — bounds elision lost on the range-seeded and descending families

- Class: elision-verdict regression (performance class, not correctness — every red program
  still computed its generator mirror's exact value; the run oracle passed in-campaign).
- Invariant broken: `checkElision(..., want="all")` — in an all-provable program every
  element access must be renamed `*_unchecked`; observed accesses kept their checks.
- Campaign seeds (all `--mode all` replays reproduce deterministically with
  `pnpm fuzz -- --mode all --start <seed> --seeds 1`):
  - `9100000049` (1/1 kept) — `for k0 in 0..a0.len()` read over `Array[i32]`
  - `9100000323` (2/2 kept) — descending threshold walk (`while 2 < j0`) over an empty
    array + classic descending walk (`j1 = len-1; while 0 <= j1; j1 -= 1`)
  - `9100000463` (4/4 kept) — descending step-2 walks over `Bytes.get` and an
    `Array` read-modify-write (`a1[j1] += 0`)
  - `9100000786` (1/1 kept) — descending threshold walk over `Bytes.get`
  - `9100001052` (mixed differential lost its provable side, renamed=0 checked=4) —
    for-range read-modify-write beside a push-in-body while (the push side behaves
    correctly; the for-range side lost its elision)
  - `9100001103` (1/2 kept, window 2) — descending step-2 over `Array` beside an
    ascending step-1 walk over `Bytes` (the ascending side elided, consistent with the
    matrix below; the descending side kept its check)
  - `9100001353` (1/1 kept, window 2) — descending walk (`j0 = len-1; while 0 < j0;
    j0 -= 1`) over an empty `Bytes` via `.get`
  - `9100001579` (1/2 kept, window 2) — descending `while 0 <= j0` over `Array` via
    `.get` kept its check; the ascending step-1 loop in the same program elided
  - `9100001955` (1/2 kept, window 2) — descending `while j1 >= 0` over `Bytes` via
    `.get` kept its check; the ascending `while a0.len() > k0` step-1 loop (reversed
    operand spelling) elided
- Minimal repro (hand-minimized from `9100000049`; compile and count
  `rho_array_get`/`rho_array_set` calls in the final IR, exactly what
  `tools/fuzz.mjs`'s `accessCallNames` walks):

  ```rho
  fn main() -> i32 {
    let mut a: Array[i32] = Array.new();
    a.push(3); a.push(9); a.push(4);
    let mut s = 0;
    for k in 0..a.len() { s += a[k]; }
    return s;
  }
  ```

  Observed: `renamed=0 checked=1` (`rho_array_get_b`). Expected by the generator's law:
  the site renamed `*_unchecked`. Program still returns 16 (correct).

  Same class, same observation, for the descending walks (returns 16 / 9 / 16 — values
  correct, checks kept):

  ```rho
  // classic descending (from 9100000323):            // threshold descending (from 9100000786, over Bytes via .get):
  let mut j = a.len() - 1;                            let mut j = a.len() - 1;
  while 0 <= j { s += a[j]; j -= 1; }                 while 2 < j { s += a.get(j) as i32; j -= 1; }
  ```

- Shape matrix probed by hand (same oracle; expected verdicts are the generator's
  contract as spelled in `tools/fuzz.mjs`'s header):

  | shape | expected | observed |
  |---|---|---|
  | `for k in 0..a.len()` read | elide | KEEP check |
  | `while k < a.len()`, `k += 1` | elide | elide (correct) |
  | `while k < a.len()`, `k += 2` | refuse | ELIDE (that is finding B) |
  | descending `while 0 <= j`, `j -= 1` | elide | KEEP check |
  | descending threshold `while 2 < j`, `j -= 1` | elide | KEEP check |
  | descending step-2 `while 1 <= j`, `j -= 2` | elide | KEEP check |
  | push in body (ascending step-1) | refuse | refuse (correct) |
  | rebound walked array | refuse | refuse (correct) |
  | pop before access (steps 1 and 2) | refuse | refuse (correct) |
  | step-2 receiver as a call parameter | refuse | ELIDE (finding B again) |

  Net: after today's bounds work, ascending condition-length `while` loops elide
  unconditionally (steps 1 and 2 alike, either condition operand order —
  `k < a.len()` and `a.len() > k` both admit), and every range-seeded or descending
  shape keeps its checks. The verdicts inverted between the two families.

- Regression window: the last clean campaign on this generator is `2734f2f04`
  (2026-12-28, 300 seeds from `9100010000`, `FUZZ_FAIL_CAP=1000`, clean). This campaign
  drew 11 red gen seeds over 2000 seeds; the gen family rides ~15% of the mode mix, so
  a 300-seed window under the same density would have expected roughly two reds —
  possible to miss, but unlikely. Two bounds re-lands sit in between and are the
  obvious first reads (unproven — this lane files, it does not fix):
  `8ae326ec1` (lane-ssa-bounds, 2026-12-29: bounds and range elision ride the
  structured-SSA form, four proof routes over the facts face) and `bbd1c660b` /
  `4c583b294` (lane-tax3, 2026-12-30 02:32, minutes before the campaign's base:
  the route-B one-time prelude learns the non-zero constant seed).

## Finding B — bounds refuse law lost on the skipped-step ascending while

- Class: refuse-law regression (the dangerous direction of the differential). The
  compiled accesses stay guarded by the loop condition in every drawn instance
  (condition re-reads `len`, counter monotone, body length-stable), and the
  pop/push/rebound refuse shapes still refuse (matrix above), so no miscompile was
  observed — but the pass now admits a shape its refuse law exists to reject, which is
  exactly the side the differential's "some" leg exists to catch.
- Invariant broken: `checkElision(..., want="none")` — a refused loop must keep its
  checks; observed renamed. Also `want="some"` legs that lost their refuse side
  (renamed=2 checked=0).
- Campaign seeds (deterministic on `--mode all` single-seed replay):
  - `9100001040` (refusal law broken, 1/1 elided) — `while k5 < a0.len() { s5 += a0[k5]; k5 += 2; }`
  - `9100000306` (mixed lost refuse side, renamed=2 checked=0) — step-1 provable loop
    beside the step-2 refused loop over one array
- Minimal repro (hand-minimized from `9100001040`):

  ```rho
  fn main() -> i32 {
    let mut a: Array[i32] = Array.new();
    a.push(3); a.push(9); a.push(4); a.push(7);
    let mut s = 0;
    let mut k = 0;
    while k < a.len() { s += a[k]; k += 2; }
    return s;
  }
  ```

  Observed: `renamed=1 checked=0` (`rho_array_get_unchecked_b`). The generator's law:
  a skipped step must refuse (the interval proof does not cover it), so the check stays.
  Program returns 7 (correct here). Same elision when the receiver is a call parameter,
  and the admission does not extend to bodies that move the length (pop/push/rebound
  bodies keep their checks).

## Finding C — bounded child outlived its watchdog wall twice at the window tail

- Class: harness/watchdog integration observation under load, not a compiler bug; both
  seeds replay green.
- What the campaign printed:
  - `expr seed=9100001055 ... bounded run failed: the bounded child did not return
    within 60s (watchdog hung?)` — the dumped program is `fn main() -> i32 { return -59; }`,
    which cannot hang.
  - `surface seed=9100001064 ...` the same stall, plus the corollary red
    `surface shape produced no run (vendored route named core, overflow-trap)` (the run
    leg never produced bytes to compare).
- Mechanics (from `tools/fuzz.mjs`'s child runner): each program child is
  `memwatch.py run --timeout 30 -- node -e GUARD_RUNNER_SRC`; the harness's own cap
  timer at max(2x wall, wall+10) = 60 s fired and SIGKILLed the wrapper. The watchdog's
  own 30 s wall never produced a kill and no quarantine record landed, so the sampler
  (or the kill path) stalled for those two children. Machine loadavg was ~15 on 12 cores
  at the time.
- Replay: `pnpm fuzz -- --mode all --start 9100001055 --seeds 1` and
  `--start 9100001064 --seeds 1` are both green (the surface seed runs its shape
  cleanly). No leaked guard-runner processes found after the window.
- Risk worth naming: under load a child can outlive the watchdog's wall silently; the
  harness's cap turns it into a red only 60 s in, and the watchdog's per-child log (a
  temp dir removed on process exit) is lost for post-mortem. If this recurs on a quiet
  machine it upgrades to a real finding.

## Green legs

Everything the campaign executed outside findings A/B/C answered clean across both
windows: throws (none), span law, run determinism + leak-freedom + OOM bounds, the
expr JS-oracle leg, the formatter contract (fmt∘fmt idempotence, never lose a comment,
AST equality, unplaced-comment honesty) over gen/mut/stress/multi/fmtgen draws, the
formatter-semantics re-run leg, inflate's zlib differential, manifest/routes/supply
refusal laws, surface builds and sourcemap laws. Exact per-family counts ride the
lane-local window logs in this worktree (uncommitted artifacts:
`lab/fuzz-campaign-9100000000.log`, `lab/fuzz-campaign-9100001065.log`, the two
`lab/fuzz-campaign*stdout.log` captures, and the per-red dumps under the gitignored
`tools/fuzz-fail/`); the final tally line prints only on green, so the authoritative
family counts for a red window are the ones a post-cure replay prints.

## Replay commands

```sh
# Deterministic gen reds (findings A and B):
pnpm fuzz -- --mode all --start 9100000049 --seeds 1   # A: for-range keeps check
pnpm fuzz -- --mode all --start 9100000323 --seeds 1   # A: descending walks keep checks
pnpm fuzz -- --mode all --start 9100000463 --seeds 1   # A: descending step-2 / Bytes / RMW
pnpm fuzz -- --mode all --start 9100000786 --seeds 1   # A: descending threshold over Bytes
pnpm fuzz -- --mode all --start 9100001052 --seeds 1   # A: mixed leg, provable side lost
pnpm fuzz -- --mode all --start 9100001103 --seeds 1   # A: descending step-2 beside ascending step-1
pnpm fuzz -- --mode all --start 9100001353 --seeds 1   # A: descending walk over empty Bytes
pnpm fuzz -- --mode all --start 9100001579 --seeds 1   # A: descending .get keeps, ascending elides
pnpm fuzz -- --mode all --start 9100001955 --seeds 1   # A: reversed-spelling ascending elides, descending keeps
pnpm fuzz -- --mode all --start 9100001040 --seeds 1   # B: skipped-step while elided
pnpm fuzz -- --mode all --start 9100000306 --seeds 1   # B: mixed leg, refuse side lost
# Non-reproducing stall legs (finding C):
pnpm fuzz -- --mode all --start 9100001055 --seeds 1
pnpm fuzz -- --mode all --start 9100001064 --seeds 1
```

The mode on a replay must stay `all` (the campaign's spelling): forcing `--mode gen`
skips the mode draw and shifts the generator's PRNG state, so the seed answers a
different program.

## Final tallies

- Seeds consumed by this lane: probe `9150000000..9150000059` (60, green) and campaign
  `9100000000..9100001999` (2000, complete across two windows).
- Campaign totals: 2060 seeds, ~1122 s of harness wall across the two windows, peaks
  681.3 MiB process / 778.2 MiB tree (window 1) and 595.0 MiB / 639.9 MiB (window 2) —
  far under the runner's 2048/4096 names, so the campaign's own budgets never moved.
- 13 distinct failing seeds: 11 gen reds (finding A on 9 seeds, finding B on 2 seeds —
  the same two verdict inversions every time) and 2 stall legs (finding C, green on
  replay).
- No throw, no span-law violation, no compiler-caused hang, no formatter-comment loss,
  no fmt∘fmt idempotence break, no manifest/routes/supply/inflate/sourcemap red, no
  quarantine, no runner breach anywhere in the campaign. The fuzzer's net caught
  exactly one compiler class today: the bounds pass's verdict inversion, both
  directions.

## Follow-up campaign — 2026-12-30 later (lane-fuzz3, range 9200000000+)

The next seeded campaign after the cures, run the same day against master `f14199cdc`
(the whole-window law `0be198eb4` plus the oracle re-takes, the superseded-records
deletion wave, the heat-plate example and the CHANGELOG sweep on top of the base
above). Verdict up front: **green** — 2000 fresh seeds, zero findings of any class.

### Campaign shape

- Tool and budgets identical to the campaign above: `pnpm fuzz` under the
  memory-bounded runner (`--timeout 900` runner wall), driver budget `--seconds 840`
  per window, per-child 2048 MiB / 30 s as the script names them.
- Fresh range `9200000000..9200001999`, two 1000-seed windows, no separate probe
  (the decade is free: prior ranges were `9000002xxx`, `9100010000..9100010299`,
  `9100000000..9100001999` and the `9150000000` probe).
- Machine: same 12-core M-series, 24 GiB. The campaign rode heavy sibling load
  (other lanes' suite runs spiked the 1-minute loadavg to 76–96 twice), which
  shaped the windows but produced no red.

Windows:

| window | seeds | wall | peak process / tree | failures |
|---|---|---|---|---|
| 1 first attempt (`--start 9200000000`) | 47 started, then supervisor stop | 55.1 s | 349.0 MiB / 423.0 MiB | 0 |
| 1 resume (`--start 9200000047 --seeds 953`) | 953 (window 1 complete at 9200000999) | 428.8 s | 739.4 MiB / 823.8 MiB | 0 |
| 2 (`--start 9200001000 --seeds 1000`) | 1000 (range complete at 9200001999) | 279.9 s | 472.5 MiB / 516.9 MiB | 0 |

The first attempt was stopped deliberately by the lane supervisor 55 s in, with the
1-minute loadavg at 76–96 from a sibling lane's suite run (at that load a window
mostly manufactures stall-class load artifacts, the finding-C class above). The stop
followed the harness's own resume law: the boundary log records every seed started
before the stop, the resume picked up at `9200000047`, and no failing draw was
re-run (there were none to re-run — zero failures printed before the stop). Both
completed legs consumed their full seed counts; the two window logs carry exactly
1000 boundary lines each, so the range is consumed exactly once.

### Results

- `FUZZ OK` on both completed legs, exit 0 both times. Zero `FUZZ FAIL` lines
  anywhere in the campaign, no `tools/fuzz-fail/` records, no `tools/fuzz-quarantine/`
  records, no runner breach (no exit 137/124), no watchdog kill.
- The bounds elision differential stayed honest on every bounds-shape draw — this is
  the direct re-test of findings A and B above on the tree with the whole-window law:
  all/none/some verdicts clean across both windows (76 + 101 mirror-checked programs).
- No stall-class observation: finding C's "bounded child outlived its watchdog wall"
  did not recur, despite the load. The prior campaign's upgrade condition (recur on a
  quiet machine) never triggered.
- Completed-leg family tallies: window 1 resume — 1118 programs executed, 219
  cleanly rejected, 76 mirror-checked, formatter 738 structural / 319 compared /
  184 skipped; window 2 — 1155 programs executed, 224 cleanly rejected, 101
  mirror-checked, formatter 792 structural / 342 compared / 204 skipped. The
  interrupted 47-seed attempt carries no tally (killed before its summary; its seeds
  printed zero failures).
- Green across every oracle the harness runs: no throw, no span-law break, run
  determinism + leak-freedom + OOM bounds, the expr JS-oracle leg, the formatter
  contract (fmt∘fmt idempotence, never lose a comment, AST equality, unplaced-comment
  honesty), the formatter-semantics re-run leg, inflate's zlib differential,
  manifest/routes/supply refusal laws, surface builds, sourcemap laws, and the
  async extern leg's leak/determinism pins.

### Verdict

The bounds cures hold: 2000 fresh seeds over the cured tree red nothing. The lane
lands no compiler change and files no finding; the window logs stay lane-local
artifacts (`lab/fuzz-campaign-9200000000*.log`, `lab/fuzz-campaign-9200001000.log`,
the stdout captures and `lab/fuzz-campaign-loop-stdout.log` in the lane worktree,
uncommitted per the convention above).
