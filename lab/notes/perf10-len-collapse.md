# PERF10 lane: the length-read collapse — condition-spelled loops stop calling len (2026-12-16)

Branch `lane-perf10`, base master 81c56e57. **Every wall number below is
provisional (load 4-6 across the session's runs, five lanes sharing the box);
the quiet re-take per wall-measurement-recipe.md is OWED.** This lane's run is
`lab/results/lane-perf10.json`; the committed `results/baseline.json` is
untouched.

## The survey that reframed the mission

The lane was sent to land "receiver length tracking / loop bounds-check
elimination". Both halves already exist on master: `bounds.ts` renames
provably-in-range sites to `_unchecked` (counting proof, interval analysis
over inductions, the zip min law, build-loop lengths, condition snapshots)
and `hoist.ts` hoists each accessed receiver's length (+12) and data pointer
(+20) into one pair of loop prologue loads. An IR survey across the lab
kernels and every std unit found **zero checked element sites in any hot
loop** — fir, luma, mandel and the SIMD std kernels carry only
`_unchecked`-renamed, hoisted, strength-reduced sites. The named-kernel lever
the mission sketched was banked by earlier lanes; the honest residue was
elsewhere.

Three residues were examined and two refused:

1. **Condition-spelled length bounds kept a per-iteration call.** `while i <
   a.len()` lowers the bound to a `rho_array_len(_b)` call in the condition
   block, re-executed every iteration. bounds.ts's condition-snapshot law
   elides the CHECKS for those loops, and hoist.ts even annotates the call
   with the hoisted length — but the call itself stayed, costing
   `local.get hoisted; local.set dst; local.get dst` around the comparison
   for arrays, and a REAL runtime call per iteration for strings
   (`rho_str_len` is the one collection len the emitter does not expand in
   place). This lane landed it. **The refusal shape that matters: any header
   mutation in the loop (push/pop on any receiver) refuses the whole loop and
   the call keeps re-reading the live length — the growing-loop semantics are
   exactly preserved.**
2. **Push-loop capacity elimination — refused, unsound.** fir's fill loop
   (2.6 of 27 ms) pays the push fast path's capacity check per iteration. A
   "reserve once, push unchecked" rewrite changes OOM behavior: a single big
   `memory.grow` can fail where geometric growth succeeds, so the rewrite
   trades a working program for a trap (or needs a runtime-conditional
   hoist, which static codegen cannot express). No lane touch.
3. **Interprocedural length through the inflate return (perf9's documented
   follow-up) — dead end as stated.** `inflated`'s length in std/image is
   decided by dynamic Huffman decoding; it is not provable even inside
   inflateZlib, so no caller-side tracking can help. The `cur[x - bpp]`
   defilter sites keep checks because the interval algebra's lower gate is
   numeric-only and `bpp` is an opaque atom — eliding them needs atom
   value-ranges (a function-wide integer range analysis), a different and
   much larger lever.

One surveyed observation, recorded for a future lane and NOT touched here:
the interval body walk accepts a user-facing `setUnchecked` site as
length-preserving (its base name is in SAFE_CALLS) where the counting proof
and hoist.ts both refuse the unchecked spelling — a loop whose tracked
receiver is wild-stored by the program's own unchecked op keeps its elided
sites on the strength of the documented setUnchecked contract
(out-of-range access is undefined within the sandbox) rather than a
compiler proof. Consistent with the language's own terms, but the two
passes disagree on the strictness of that one shape.

## What landed (hoist.ts only, ~70 LOC)

`HEADER_NEUTRAL` gains `rho_str_len` (a string's count word is immutable —
concat allocates fresh). After the prologue splice, `collapseLenReads` walks
the loop interior and replaces every len-shaped call carrying a hoist
annotation AND `borrowRecv === true` with `loadLocal dst <- hoistedLen`.
Coalescing folds the copy into its single reader, so the condition's
comparison names the hoisted local directly — the exact shape the hand-hoisted
`let n = a.len(); while i < n` spelling emits. Value-identical by
construction (the call it replaced already read that word — that is what the
annotation law means); a length read can neither trap nor allocate; the
deleted call was borrowed, so no drop moves. The iterative walk follows the
bounds/rc WalkFrame pattern — the recursive first draft threw RangeError on
the 20000-arm match trees exactly as the bounds.ts comment predicts (caught
by the existing deep-match bounds tests, fixed before any commit).

Refusal cases keep their calls, each pinned: push/append in the body, a
rebound receiver, a nested `while` with a mutation, a foreign call (the
borrowed-variant RC law is re-pinned on that surviving shape in
borrow.test.ts).

## A/B (provisional, contended; method in lane-perf10.json)

| shape | V8 in-process | wasmtime (gross) | wasmtime (net of 8.3 ms start floor) |
| --- | ---: | ---: | ---: |
| condlen (array condition loop, 1M x 40) | 0.891 | 0.899 | 0.84 |
| strlen (string condition loop, 10.5M iters) | 0.984 | 0.728 | 0.56 |
| fir | 0.998-1.003 | — | — |
| luma | 0.999-1.004 | 0.953 | — |

The V8 string number is muted by engine inlining: `rho_str_len_b`'s body is
five instructions and TurboFan inlines it, so the per-iteration call becomes
a header load that the loop's add-chain latency hides. Wasmtime does not
inline it, and there the string loop's wall drops by nearly half net of
process start. fir/luma parity confirms no kernel regression (one first-round
1.087 was tiering noise, reproducible as parity after warm rounds).

## Gates (all at this working tree, uncommitted)

- `pnpm build`: exit 0. `pnpm test`: full workspace — see the lane report for
  the exact exit codes (the baseline run's site browser search test flaked
  under a load spike and passed on re-run and standalone, same as perf9 saw).
- `node tools/claimcheck.mjs`: **GREEN=404 RED=0** — +3 probes
  (`opt/condlen-collapse-irshape`, `opt/condlen-push-keeps-call`,
  `opt/condlen-strlen-run`); `rc/len-borrow-shape` carries a never-taken
  guarded rebind now, because a plain len loop collapses to zero call sites
  and the borrowed-variant law needs a surviving site to pin.
- `node tools/fuzz.mjs --start 3 --seeds 12`: FUZZ OK — 12 seeds, 9 programs
  executed, 5 cleanly rejected, 1 mirror-checked, formatter invariant green,
  0 abandoned.
- compiler.js gzip 131.19 KB against the site's `< 132` pin (+0.11 KB over
  master's ~131.08, measured by bundling both dists with the site's esbuild
  recipe); changelog chunk 73.62 KB against `< 74`. Neither ceiling moved.
- compiler suite 2696 pass / 0 fail standalone before the full gate; the lane
  rewrote one borrow test whose loop-body `s.len()` call site the collapse
  legitimately removes (the borrowed law re-pinned on the refused twin) and
  added five hoist tests (array + string collapse shapes, push, rebind,
  nested-while refusals).

## Artifacts

- `lab/scratch/perf10/ab-driver.mjs` — the interleaved same-process V8 A/B.
- `lab/scratch/perf10/wasmtime-ab.mjs` — the wasmtime CLI A/B with the null
  kernel floor.
- `lab/results/lane-perf10.json` — the recorded numbers.

Provenance (2026-12-18, layout lane): the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and per-lane result records — was removed from the tracked tree (555 files, 39% of it compiled artifacts) and is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`); the numbers above stay reproducible from that branch.
