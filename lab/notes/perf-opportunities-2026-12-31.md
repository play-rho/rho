# Perf opportunities scan, 2026-12-31 — measurement only (the cures' menu)

The scan's question: is there optimization room left — memory footprint,
algorithm complexity. Every number below names its exact bounded command; the
machine is the standing M4 Pro (12-core, 24 GiB, darwin arm64 25.2.0), node
v26.15.0. The fleet rode its working band during the sweep (1-minute loadavg
2.0-3.4 across the legs): the footprint columns (the runner's
`ri_phys_footprint` peaks, and the phase legs' post-GC heap) are
load-invariant; wall columns carry that weather and say so where they carry a
claim. Raw records: `lab/results/perfscan-ladders-2026-12-31.json` (ladder reps, the phase
attribution legs, the suite-file census, the kernel residuals and the
interleave probe readings), `lab/results/perfscan-languse-2026-12-31.json`
(the utilization census).

## Ranked opportunities

| # | opportunity | evidence (numbers + command) | suspected mechanism | suggested cure | effort |
|---|---|---|---|---|---|
| 1 | **oir-hoist is quadratic in module size** — the one measured superlinear pass on this tree | fns ladder, per-pass walls: `oir-hoist` 173.5 → 673.7 → 2759.3 ms across 2000 → 4000 → 8000 functions (3.88x, 4.10x per 2x — exponent ~2.0); at 8000 functions it is 56% of the whole compile (2759 of ~4900 ms). Command: `python3 tools/memwatch.py run --process-mib 8192 --tree-mib 16384 --timeout 1800 -- node lab/perfscan-ladders.mjs --phase fns 8000` (record: perfscan-ladders-2026-12-31.json's phaseLegs) | `hoistOnForm` is called per function from the driver loop (src/oir/hoist.ts, the `for (const fn of module.funcs)` walk) and builds `oirFacts(module, analyses)` INSIDE that walk (hoist.ts:396); oirFacts' construction eagerly materializes `new Map(module.funcs.map(...))` over the whole module (src/oir/facts.ts:694) — O(functions²) map inserts across the pass (64M at 8000). Every other oirFacts call site builds once per pass (oir/bounds.ts:370, rcborrow.ts:404/689) or per bounded inline iteration (inline.ts:2038) | **LANDED 2026-12-31**: the construction hoisted to the driver, the face passed in — the per-fn lazy maps inside oirFacts are fn-keyed so sharing across the pass is safe, and the analysis cache already carries substrate builds across functions; the face is built once in `oirHoistInvariantAccess` and passed into `hoistOnForm` (facts proved function-invariant across the walk; facts.ts untouched), `oir-hoist` now reads 47.4 → 103.5 → 264.2 ms at the same rungs (medians of 3 — 3.6x / 6.4x / 11.2x faster; the interleaved same-window leg at 8000 reads 9.9x, and the whole compile's totals now scale 1.85–1.93 per 2x), with outputs and emitted module bytes byte-identical (record: `lab/results/hoistfacts-ab-2026-12-31.json`) | S |
| 2 | **The substrate-cap cliff: cost and memory are discontinuous at 131072 instructions** — a just-under-cap body pays the maximum; the same body slightly larger skips the whole layer | match ladder, per-pass walls at 5000 (110063 instrs), 10000 (110232 instrs, under cap) and 20000 arms (220425 instrs, over cap): the optimization layer reads oir-bounds 271.0 / 307.8 / **6.6 ms**, oir-lcgunroll 185.7 / 184 / **2.0**, oir-unroll 170.8 / 175.8 / **3.9**, oir-hoist 175.9 / 166.2 / **9.6**, oir-strength 205.6 / 205.9 / **7.3** — while oir-constprop (230.5 / 324.3 / 615.6), oir-vectorize (175.5 / 161.8 / 342.8) and emit (121.4 / 132.6 / 196.7) scale linearly through both faces. Total wall is flat ~1.8-2.1 s across 5k/10k/20k. Peak process footprint reads 756.5 / 886.4 / 863.4 MiB (medians of 3 reps) — the under-cap rung is the peak. Command: `python3 tools/memwatch.py run --process-mib 8192 --tree-mib 16384 --timeout 1800 -- node lab/perfscan-ladders.mjs --phase match 10000` (and `--phase match 20000`; record: perfscan-ladders-2026-12-31.json's phaseLegs) | The facts layer's size gate (facts.ts's SUBSTRATE_INSTR_CAP = 131072, the bail census's "substrate-cap" reason) declines the whole optimization face at once: a body one instruction under the cap funds every oir pass, a body one instruction over funds none. Cost and memory jump at the boundary instead of tapering | **LANDED 2026-12-31** (spec/internals/optimization-ir.md's decision 8, first written in decision 7's terms): the budget moved to the measured-linear range's edge — one shared constant and one capped counter (`src/oir/cap.ts`, `SUBSTRATE_INSTR_CAP` 131072 -> 262144) across the facts substrate gate and the three per-pass pre-gates (hoist, strength, unroll), the move-repair walk keeping its own `REPAIR_INSTR_CAP` at 131072. The gated layer's cost goes from 0.025x per 2x body (a free decline that made a 220k body compile FASTER than the 110k body beside it) to 2.23x per 2x — the ungated faces' own class — with the under-cap face byte-identical and the whole corpus's behavior zero-drift; the over-budget body now pays a proportional wall (3263.3 ms min at the 20k rung under load; the earlier quieter-window take read 2268.6 ms). Record: `lab/results/capsmooth-ab-2026-12-31.json` | M |
| 3 | **interleave3Into's carrier residual** — the bytes family's one below-bar memory row; the cure candidate is already measured and lands at the copy's bandwidth | Re-confirmed twice today (`python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 900 -- node packages/cli/dist/cli.js run lab/kernresid-interleave-probe`; record: perfscan-ladders-2026-12-31.json's suiteFiles): committed struct arm 0.3867 / 0.3917 ms, the local-tables candidate 0.2920 / 0.2958 ms (1.32x faster in the same window), deinCtl 0.2986 / 0.2990. Today's copyCtl control reads 1.7448 / 1.7879 ms — the window's memory bandwidth is fleet-contended (the quiet record's copy control reads 0.2817 ms), so ratios-to-copy are not comparable in this window; the committed quiet-window record (lab/results/kernresid-probes.json, today's date) holds the bar numbers: struct 1.49x / 1.56x the copy vs the 1.5x memoryBound bar, local 1.06x / 1.19x | The nine swizzle index tables ride a per-call struct whose fields the walk re-reads every group; the local-`let` carrier (deinterleave's own spelling) hoists them — the identity gate (byte-identity at all 14 sizes, both engines) already passes for it in the probe | RESOLVED 2026-12-31, by a different lever than the scan-time plan below: the residual closed at the reference join (the row is judged by its memoryBound copy floor against the same-bytes 3n baseline the row's `copyAt` declares, never the 2.5x acceleration bar) and the fresh census take reads promise-holds on both engines — the committed arm's bytes unchanged, the local carrier never landed. The scan-time plan: re-spell bytes.rho's interleave3Core default-build arm onto the local carrier under the probe's identity gate; the probe and its -wt twin are the gate harness | S |
| 4 | **The json kernel is the one bench family above its floor** | `python3 tools/memwatch.py run --timeout 900 -- node lab/perfscan-kernels.mjs` (same-window JS floors, min-of-9 + churn re-check, loadavg 3.25; record: perfscan-ladders-2026-12-31.json's kernelResiduals): json 1 MiB — rho 27.36 ms vs js 17.53 ms = **1.56x** (recorded floor 1.40x, compute-baseline.json 2026-12-20). resize 1024x1024 — 0.87x today (floor 1.41x; rho_vs_floor 0.58, faster than its recorded floor). mandel — 0.95x today (floor 0.99x). fir/luma/fnv/fft ride their floors per the committed records (0.18-1.11x) | The phase mirror (lab/jsonphase-profile.mjs; records jsonphase-profile-2026-12-31.json and -after-) attributed the miss before any cure: of the kernel's ~27 ms the parse was ~19 ms against the twin's ~8-9.5 — scan ~5.0, materialize ~2.1, arenas+close+node allocation ~9.2, member sort+dedup ~2.7 — while the generation (7.0 vs 7.6) and the walk (2.5 vs 1.6) already sat at or under parity. The tree build was the family's cost, not the byte scanning; the JS floor allocates V8 new-space objects with inline-cache construction on the same walk | profiled before any cure (the phase mirror attributes the json.rho parse walk through the real pipeline); the cure was a spelling cure in std/json — **LANDED + GAP-FILED 2026-12-31**: three source cures in std/json (the flat tree build — each open container's own growable array becomes the tree payload at close, no arena, no close copy; the fused member close — one walk proves key-sorted with no duplicate run and skips the sort + dedup; the byte-direct scans — skipWs and the digit walks classify the raw byte), every output byte-identical (the A/B's checksum identical on both engines; the json_api driver, the number fuzz's 235 cases bit-exact, lab.test's goldens and size budget, the language synthesis suite, the example and toml consumers, the lint gate all green). The A/B (lab/results/jsonkern-ab-2026-12-31.json, lab/jsonkern-ab.mjs; calibrated interleaved min-of-rounds, one process, 12 rounds, loadavg 2.58 — the sweep's own band — calibration healthy 0.99x): V8 27.81 → 22.13 ms (**0.80x**), wasmtime 49.21 → 40.19 ms (**0.82x**), ratio to the same-window JS twin 1.47x → **1.17x**. THE GAP FILING (measured-beside-floor): the residual 1.17x over the 1.10x parity bar is the parsed tree's per-node heap allocation and reference-count traffic — the post-cure mirror reads the parse at ~13.1 ms as scan ~3.9, materialize ~2.0, member close ~0.1, and ~7.1 ms of node allocation — ~129k Json variant nodes, the Members, each string's and key's Bytes and each container's array, riding the deterministic allocator with RC header traffic. That shape is std/json's public tree law (the Json enum, the sorted Array[Member], Bytes-carried strings), so no std/json source cure can remove the floor; the compiler lever it names — a value-struct/inline-storage face for the tree's nodes, or allocation/RC elision the optimizer owns — is a compiler lever, not a std spelling cure. The family stays measured beside its floor at 1.17x | M |
| 5 | **The compiler fast suite's memory concentrates in one file, and today's peak sits 3.2x under its record** | `NODE_OPTIONS=--max-old-space-size=8192 python3 tools/memwatch.py run --process-mib 8192 --tree-mib 16384 --timeout 1800 -- node --test packages/compiler/dist/test/<file>` (record: perfscan-ladders-2026-12-31.json's suiteFiles): locals-ceiling.test.js **2206.5 / 2195.8 MiB** (13.9 / 13.7 s) — the representative heavy set's peak; scaling.test.js 1161.4 MiB (78.7 s); oir-locals-ceiling.test.js 710.6 MiB (5.9 s); devirt-inter.test.js 344.1 MiB (0.86 s); postfix-chain-depth.test.js 48.4 MiB (0.33 s). The recorded figure for locals-ceiling was 7010 MiB RSS (2026-12-29) — today's tree reads 3.2x lower at the same named heap | The seal-marker and move-repair cures shrank the deep-body compiles; the file's own budget name (the package's 8192 MiB V8 heap) is now sized for a peak that no longer exists | No code cure. The action is a re-measure-and-rename at the next natural change of the package test scripts (the measurement law's own response; numbers-only, the ceilings are wide safety nets) | S |
| 6 | **Language-feature utilization: the corpus hand-rolls where the language reads cleaner** (a list, not a rewrite) | Census (lab/results/perfscan-languse-2026-12-31.json; the heuristic counts `let mut v = 0;` whose name appears in `while v <` and `v += 1` within 2000 chars): **rho-libs** 859 manual-index while loops of 1485 while loops (194 range-fors, 101 files); **showcase** 47 of 78 (2 range-fors); std-src 46 of 276 (111 range-fors); std-tests 386 of 522. std/iter adoption is thin: 36 import sites corpus-wide (the iter-lazy note itself diagnoses why: every eager combinator allocates an intermediate array; the lazy view landed 1.4). Interpolated string appends in loops: 13 std-src + 57 std-tests + 16 rho-libs + 20 showcase + 398 repo-tests (+2 examples; some hits are doc comments) — the standing lever map (lab/notes/std-string-append-sites.md) already names the cure: a compiler lever (non-interpolating char/byte append or a builder), no std rewrite can remove the formatter call pair | The language's cleaner forms exist (range-for 798 uses corpus-wide; for-in over fixed arrays lowers unrolled, examples/fixed-arrays.rho; std/iter eager + lazy; iter/extremes with 150 references) but the library corpus predates or never adopted them. Hand-rolled scalar min/max is NOT a duplication problem: std/math.min/max exist and the corpus spells clamps as if-expressions (idiomatic) | the stdlib sweep: migrate rho-libs' dynamic-array walks onto iter surfaces where it reads cleaner — a mechanical, test-pinned sweep; the compiler lever: the string-append lever the note maps | M (iter adoption) / L (string append) |
| 7 | **The front-end's nesting caps bound every deep-source shape** (a language limit, recorded for the design ledger) | `python3 tools/memwatch.py run --process-mib 8192 --tree-mib 16384 --timeout 1800 -- node lab/perfscan-ladders.mjs --child depth 225` (and 300, and nest 300/500): parenthesized expressions refuse at PARSER_MAX_NESTING_DEPTH = 600 parser nesting levels (paren + binary each count, so ~250 paren levels measured: 150 compiles, 225 refuses); nested blocks refuse at the same counter (nest 100 compiles, 300 refuses). The substrate's deep chains cannot be spelled at all — they arise only from match lowering (which is why the match ladder is the depth probe that scales, and why the cured match ladder's linearity matters) | The parser's recursion guard (parser.ts:291) counts paren and block nesting on one counter; the guard is the stack-safety cure's own face | No cure unless a use case appears (deep expression trees from generators would need the substrate path anyway, which is linear today). Ledger entry only | L (if ever) |

## The ladders (scan 1) — does the cured state still grow superlinearly?

Command per rung (`RHO_MEMWATCH_REGISTRY` exported; no rung breached):
`python3 tools/memwatch.py run --process-mib 8192 --tree-mib 16384 --timeout
1800 -- node lab/perfscan-ladders.mjs --child <shape> <rung>`. Each rung is a
fresh node process compiling once through the public `compile()` entry; the
peak column is the runner's own `peakProcess` report; reps where taken are
all shown. Full reps and per-rung IR/wasm sizes:
lab/results/perfscan-ladders-2026-12-31.json.

### match — literal arms in a counting while (the deep-chain shape match lowering produces; the elastic class's original face)

| arms | peak MiB (reps) | wall ms | IR instrs |
|---|---|---|---|
| 1000 | 296.9 | 487.1 | 30015 |
| 5000 | 756.5 (756.5 / 644.2 / 890.8) | ~1810 | 110063 |
| 10000 | 886.4 (886.4 / 902.2 / 837.3) | ~2066 | 110232 |
| 20000 | 863.4 (872.7 / 816.3 / 863.4) | ~1878 | 220425 |

Growth factors: 1k → 10k (10x body) reads **2.99x memory, ~4.2x wall**;
5k → 10k reads 1.17x memory per 2x; 10k → 20k reads **0.97x per 2x — flat**.
No superlinear growth survives; the 8-GiB class that once OOM'd here now
peaks under 0.9 GiB and the 20000-arm rung compiles in ~2 s. The flatness
above 5k is the cap cliff (opportunity 2), not a cure: the over-cap rung
declines the optimization layer the under-cap rung funds.

### stmts — alternating add/multiply statements on one accumulator (adjacent statements never fold)

| stmts | peak MiB | wall ms | IR instrs |
|---|---|---|---|
| 1000 | 74.3 | 54.1 | 1508 |
| 5000 | 70.7 | 115.1 | 7508 |
| 10000 | 171.8 | 181.6 | 15008 |
| 20000 | 303.3 | 409.3 | 60005 |

Growth: 1k → 20k (20x body) reads **4.08x memory, 7.6x wall** — linear
(wall exponent ~0.84), memory sublinear.

### depth — right-nested `1 + (1 + (…))` paren expressions

| paren levels | peak MiB | wall ms | note |
|---|---|---|---|
| 75 | 17.2 | 21.1 | compiles; folds to one constant (IR 2 instrs) |
| 150 | (child maxRss 94.5 MB) | 22.3 | compiles; the runner's 0.1 s sampler missed the 0.3 s process' peak |
| 225 | — | — | **refused**: parser nesting cap (600 levels) |
| 300 | — | — | **refused** |

The expression ladder cannot scale by design — the front-end cap (opportunity
7) is the finding.

### nest — nested ifs (block nesting)

| levels | peak MiB | wall ms | note |
|---|---|---|---|
| 100 | 73.1 | 44.4 | compiles |
| 300 | — | — | **refused**: parser nesting cap |

### fns — many small functions (module scale; main calls every 16th)

| functions | peak MiB | wall ms | IR funcs |
|---|---|---|---|
| 500 | 186.6 | 285.9 | 501 |
| 2000 | 295.3 | 845.6 | 2001 |
| 8000 | 775.5 | 4924.6 | 8001 |

Growth: 500 → 8000 (16x) reads **4.16x memory** (sublinear, exponent 0.54)
and 17.2x wall — linear overall, but the top leg alone reads 5.82x per 4x,
and the phase attribution put ALL of that excess in one pass: oir-hoist
(opportunity 1 — cured 2026-12-31 after this scan; the face now builds
once per pass and the pass reads linear, the A/B in the row's landing
note). Excluding oir-hoist, every pass scales ≤ linear
(oir-constprop 123.1 → 416.2 ms per 4x = 3.4x; oir-bounds 92.6 → 351.3 = 3.8x;
check 66.6 → 169.1 = 2.5x).

### Where compile memory concentrates (the phase legs' post-GC retained heap)

match 10000: retained heap climbs through the oir passes — 133 MiB after
devirt-inter, 402 after oir-bounds, 526 after oir-lcgunroll, 649 after
oir-vectorize, 786 after oir-unroll, **815 MiB after escape** — then
rc-insert's rebuild releases it to 88 MiB. The pre-RC passes carry the peak;
insertRc's rebuild is the release point. match 20000 peaks earlier and lower
(501 MiB after oir-bounds; the cap decline keeps the layer's junk out).
stmts 20000 spreads flat (peak 229 MiB at borrow-sandwich; released to 56 by
read-only-params). Command: the `--phase` legs in
lab/results/perfscan-ladders-2026-12-31.json's phaseLegs.

## Scan 2 — suite-level footprint

Representative heavy file set (the suite's biggest compile generators, grep
`for (let … < N)` over packages/compiler/test), each file alone, the
package's named heap (`NODE_OPTIONS=--max-old-space-size=8192`) under the
runner at 8192/16384:

| file | peak process | wall |
|---|---|---|
| locals-ceiling.test.js | **2206.5 MiB** (rep 2: 2195.8) | 13.9 s |
| scaling.test.js | 1161.4 MiB | 78.7 s |
| oir-locals-ceiling.test.js | 710.6 MiB | 5.9 s |
| devirt-inter.test.js | 344.1 MiB | 0.86 s |
| postfix-chain-depth.test.js | 48.4 MiB | 0.33 s |

Memory concentrates in locals-ceiling's splice shapes — and sits 3.2x under
the 7010 MiB the measurement record carried from 2026-12-29 at the same
named heap (opportunity 5).

Environment observation, recorded not cured: the scaling.test.js leg red
once (exit 1, a wall-pin breach surviving its re-measure rounds) while the
fleet carried load ~3, and was green (fail 0, skipped 0) on the immediate
re-run — the documented loaded-machine class the wall pins' own guards
name, riding a concurrently busy window, not a scan finding.

## Scan 3 — runtime kernel residuals

`python3 tools/memwatch.py run --timeout 900 -- node lab/perfscan-kernels.mjs`
— the three slowest-vs-floor families from the committed records, DEFAULT
size, one process, rho and its JS floor measured in the same window by the
house method (3 warm-ups, min-of-9, checksum-checked, 3-run churn re-check;
all churn ratios 0.88-1.01):

| family | rho ms (today) | js ms (today) | ratio today | recorded floor | verdict |
|---|---|---|---|---|---|
| resize 1024x1024 | 6.58 | 7.56 | 0.87x | 1.41x (2026-12-20) | faster than its floor — no room claimed |
| json 1 MiB | 27.36 | 17.53 | **1.56x** | 1.40x | **the residual family** (opportunity 4) — cured to 1.17x same-window by std/json's source cures, gap-filed beside its floor (the per-node allocation floor, the row's own cell) |
| mandel 1600x1000x255 | 208.69 | 219.18 | 0.95x | 0.99x (2026-12-21) | at floor |

interleave3Into residual check: see opportunity 3 — closed since this scan:
the row's residual cured at the reference join, not the kernel (the row is
judged by its memoryBound copy floor against the same-bytes 3n baseline the
row's `copyAt` declares, never the 2.5x acceleration bar), and the fresh
census take reads promise-holds on both engines (the record's
copy-reference join rows name the cure). The committed arm's bytes are
unchanged.

## Scan 4 — algorithm-complexity probes

1. **Measured (the ladder phase legs)**: the only superlinear pass on this
   tree at scan time was oir-hoist, quadratic in module size (opportunity 1;
   cured 2026-12-31 — the face now builds once per pass and the pass reads
   linear, the A/B in the row's landing note). Every other
   pass on every ladder reads ≤ linear (per-2x walls: match 5000→10000
   oir-constprop 1.41x, oir-bounds 1.14x, emit 1.09x; fns 2000→8000 per 4x:
   constprop 3.4x, bounds 3.8x, devirt-inter 3.4x, inline 3.0x, check 2.5x).
2. **Inspected (fresh grep over the hot passes)**: fold, vec, legalize,
   inline, coalesce, devirt, devirt-inter, facts, bounds, hoist, strength,
   unroll, rcborrow — every linear-scan hit (`.includes` / `.indexOf` /
   `.find` / `.filter` / `.some`) sits inside a bounded per-candidate set
   (loop-header params, a tracked window's rows, a callee's arg list,
   MAX_VECTORIZES_PER_FUNC-bounded plan lists). No new superlinear shape
   found by inspection.
3. **Prior surveys still hold**: the 2026-12-23 complexity survey's 15 sites
   (lab/results/complexity-survey-2026-12-23.json) are all fixed or
   acquitted — strpool/constpool/link-doors cured with linear-band after
   numbers, the rest acquitted with named bounds; the did-you-mean quadratic
   carries its 35.4x cure record. One site left without a verdict there
   (diagnostics.ts registryEntry's 71-row linear find per code lookup) is
   bounded by the table's fixed row count — re-listed here as noise, not an
   opportunity.

## Scan 5 — language-feature utilization

The census table lives in
lab/results/perfscan-languse-2026-12-31.json; opportunity 6 carries the
reading. The short form:

- The language's cleaner forms are real and used — range-for 798 uses
  corpus-wide, for-in over fixed arrays lowers unrolled, std/iter eager +
  lazy, iter/extremes — but adoption is thin exactly where the code is
  densest: rho-libs (859 manual-index while loops, 2 iter imports) and
  showcase (47 manual-index loops, 0).
- The interpolated-append lever is already mapped by
  lab/notes/std-string-append-sites.md (a compiler lever; no std rewrite
  can remove the per-char formatter call pair) — my census re-counts the
  sites so the map's totals stay current (13 std-src today vs the note's 27
  post-cure count: the census's narrower regex sees the same shrinking
  class).
- Hand-rolled scalar max/min: not a duplication problem — std/math.min/max
  exist, iter/extremes carries the array forms with 150 references, and the
  corpus spells clamps as if-expressions (idiomatic rho, not a
  reinvention).

## Method notes

- The ladder harness (lab/perfscan-ladders.mjs) compiles through the public
  `compile()` entry (child mode) or the pipeline's registered pass sequence
  with per-pass walls and post-GC heap at every boundary (phase mode — the
  same drivers the manager calls, the speed level's set). The kernel harness
  (lab/perfscan-kernels.mjs) mirrors lab/run.mjs's method on the three
  families it re-measures; the json kernel rides the builtin std dependency
  route exactly as lab/compute-run.mjs does.
- peakProcess/peakTree are the runner's macOS `ri_phys_footprint` readings —
  load-invariant. Wall columns are single-shot compiles on a fleet-busy
  machine: they carry the weather; the per-2x factors quoted from them are
  same-window comparisons and the repeats (match 5k/10k/20k x3) read within
  ±10% of each other's walls.
- No gate was run; no cure landed; the compiler sources are untouched —
  the scan adds lab/perfscan-ladders.mjs, lab/perfscan-kernels.mjs, the
  lab/results/perfscan-* records and this note.
