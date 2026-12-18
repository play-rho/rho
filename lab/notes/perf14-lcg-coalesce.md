# PERF14 lane (perfcoal): the LCG fill clones learn to coalesce — and the dropped-write hole they hid closes (2026-12-18)

Branch `lane-perfcoal` (worktree /private/tmp/rho-lane-perfcoal), base master
faedffcf. **No wall claims this lane** (a background watcher owns the
quiet-window re-take; the session machine carried seven lanes). Everything
below is structural: wat instruction counts over `wasm2wat --enable-all`
disassembly, module bytes, and the lab goldens' own checksum assertions.
This lane's run is `lab/scratch-lane-perfcoal.json` (untracked, for the
merger); the committed `results/baseline.json` is untouched. Lane session
wall time: ~4.5 hours including discovery, implementation and gates.

## Discovery: which attribution levers are still unlanded

The perf-attribution queue (lab/results/perf-attribution.json, 2026-12-14) is
four days stale; later lanes banked most of it. Today's master, verified
through the real pipeline:

- Priority 1 (LCG recurrence rewrite): **LANDED** — `lcgunroll.ts` (the
  a^k/c^k constants are in every kernel's fill).
- Priority 2 (fir tap-loop coalescing + unroll): **LANDED** — fir's tap loop
  is straight-line unrolled across all 32 taps, walker-shared, sign-fix
  folded; fir sits at 0.57x rust in the committed baseline.
- Priority 3 (push fast path): **LANDED** (perf9/perf10/presize).
- The residue, and this lane's lever: **the fill group clones were
  un-coalescable.** lcgunroll's `body.slice(1, storePos + 1)` cloned the
  recurrence's step chain MINUS ITS FIRST INSTRUCTION into every element
  segment — a dead `state = t34 * 1664525 + 1013904223` chain reading an
  UNINITIALIZED temp (`$t34.lhs`, wasm default 0), writing `state` dead,
  ~14 emitted ops per byte, ~56 per 4-byte group, in BOTH fir's and luma's
  fills. And all four clones reused the SAME temp names, so every segment
  temp was four-times-written: the coalescing pass's write-once law (and the
  emitter's adjacent-pair plan) refused everything — the exact
  "luma's temp-local coalescing" item the mission queued, blocked by the
  clone construction, not by coalesce.ts.

## The silent miscompile the clones were hiding

While tracing the clone shape, a differential probe hit a WRONG VALUE on
unmodified master: a user-local write spelled between the store and the
counter step (`buf.set(...); y += 1; i += 1` over a `let mut y`) is DROPPED
from the group loop — the rewrite rebuilds only `k += 4` there — so the
group iterations ran without `y`'s update. rho printed 1916775509 against
the 2106776099 ring model, with `rcVerify` green. The pass's existing guard
there refused only READS of `s`, not foreign WRITES. Fixed by the
counter-step region law (below); the differential case is pinned
(`lcgunroll.test.ts`, "the dropped-write hole").

## What landed (~250 lines, lcgunroll.ts only; coalesce.ts untouched)

1. **Segment slicing per the pass's own comment**: `body.slice(stepAt + 1,
   storePos + 1)` — the clones start AFTER the step's producer chain. The
   chain-membership check (pre-existing) is what makes slicing safe.
2. **Counter-step region law**: every writer in `body[storePos+1..stepPos]`
   must belong to the step's own producer chain or be the counter. Refuses
   the dropped-write shape (and `buf = ...` there) instead of silently
   dropping it.
3. **Per-clone privatized temps**: each clone gets fresh locals (named
   `$lcg.e`) for every non-heap TEMP the segment writes, inheriting the
   original's wasm type (fir's value chain is f32). Coalescing folds every
   copy; the emitter stacks the write-once consts. Heap copies (the
   receiver's `$tNN.recv`) and user scalars (fir's `let u = ...`) stay
   shared and verbatim — the clones re-run the same writes in the original
   order, which is exact, and the loop exit value is the last executed
   segment's write, like the original's last iteration.
4. **Clone-rename laws** (checked at recognition, refusals leave the loop
   untouched): (a) privatize only write-once non-heap temps; (b) every
   segment read is s/k (substituted), a privatized-or-shared local written
   earlier in the same segment, a heap local, or a local the loop never
   writes — anything else names a PREVIOUS iteration's value and refuses;
   (c) no instruction outside the segment (condition, step chain, counter
   step, enclosing list after the loop) reads a privatized temp — the
   GVN-shared-constant case. The full `instrReads` enumeration mirrors
   coalesce.ts's reads ledger so a read can never be missed.

## Structural deltas (the proof standard; wall claims forbidden)

Innermost fill-loop bodies from wasm2wat (`/tmp` probes this session):

| loop | master ops/group | lane ops/group |
| --- | ---: | ---: |
| luma fill group (4 bytes) | 212 | **84** (-60%) |
| luma fill tail | 53 | **29** |
| fir xs fill group (4 f32) | 280 | **112** (-60%) |
| fir cs fill group (4 f32) | 280 | **120** (-57%) |
| fir fill tails (2) | 70 / 70 | **40 / 38** |
| fir tap loop (32 taps) | 286 | 286 (untouched — the pass does not fire there) |
| luma reduce group + tail | 128 / 68 | unchanged |

Module bytes: luma 5178 -> 4884, fir 6766 -> 6024, fnv 4788 -> 4555,
mandel unchanged (3892 on BOTH master and lane — `baseline.json`'s 3894 is
stale on master itself). Every kernel sits far under its committed-bytes
x 1.25 budget; the lane SHRANK every module it touched. compiler.js gzip
177.45 KB against the site's 266 budget (no pin move).

Contended run walls (direction only; checksums asserted bit-exact before
timing — this is NOT a wall claim): luma 95.92 -> 84.87 ms in-process vs
rust 83.2 -> 74.5 under the same load, ratio 1.15 -> 1.14; fir 12.6 ->
12.47 (already 0.57x). The quiet watcher decides the quote.

## Gates

- `pnpm build`: all packages green.
- Compiler suite: **3566 pass / 0 fail** (was 3566 incl. the 4 new tests —
  the suite total moved with them; lcgunroll.test.ts is 26 cases now).
- `node tools/lab.test.mjs`: 18/18, budgets green.
- `node tools/claimcheck.mjs`: **GREEN=545 RED=0** — +1 probe,
  `opt/lcg-coalesced-irshape` (IRSHAPE: exactly ONE state write in the
  group body — the s4 store-back — and zero `loadLocal` in the group body,
  i.e. every copy coalesced; a red means the clone shape regressed to
  aliased temps or the dead step chain returned). `opt/lcg-fires` is
  untouched and still green (its fill program exercises the new shape).
- `node tools/fuzz.mjs --seeds 2000`: FUZZ OK — 2203 programs executed,
  550 cleanly rejected, 242 mirror-checked, formatter invariant green, 0
  failures (16 s; no seed stalls this session).
- Kernel goldens: all four kernels bit-exact default AND small
  (`node lab/run.mjs --out scratch-lane-perfcoal.json`; mandel 99989452/
  1562711, fir 4483884111405158/140155835816922, luma 5266964821/32895964,
  fnv 4282374358021653509/4579857950290183545).

## Hazards for the merge

- `lcgunroll.ts`'s header law and `buildGrouped`'s doc comment changed with
  the code — doc lanes citing the old slice/clone wording will conflict;
  take this file's version.
- `tools/claimcheck.mjs` grew one probe at the `opt/tap-unroll-fires` /
  `opt/signfix-fires` boundary — probe-list merges are mechanical.
- The 4 new tests sit at the END of `lcgunroll.test.ts` (three inside the
  refusals describe, one new describe) — low conflict risk.
- The site's changelog EN/zh bullet and the lead-pin dance are the lead's,
  per lane law. Paste-ready EN bullet: "the LCG fill rewrite's group clones
  now privately own their temps (write-once again, so coalescing folds the
  copies) and stop re-running the recurrence's step chain per element —
  luma's and fir's fill loops emit 60% fewer instructions per group — and a
  user-local write spelled between the store and the loop's counter update
  is no longer silently dropped from the grouped loop (it refused the
  rewrite instead; it used to miscompile with a green RC verifier)."
- `lab/scratch-lane-perfcoal.json` is this lane's run record (untracked);
  delete or take it at merge.

## Residue for a future lane

- The fill group's per-byte value chain still carries const/set/get triples
  (`i32.const 16; local.set; ...; local.get`) inside loops — the emitter's
  cleanup plan folds ADJACENT producer/consumer pairs only; a non-adjacent
  write-once const fold in the plan is the next ~2 ops/byte on this loop.
- The byte-cast `(x & 255) as byte` emits two `and 255` masks (the source
  mask + the cast's range mask; store8 truncates anyway) — a mask-of-mask
  fold in constprop or the plan is a 1-op/byte lever.
- The mandel baseline row (3894 bytes) is stale on master (3892) — refresh
  whenever the quiet-window wall re-take rewrites `baseline.json`.
