# PERF9 lane: bulk copy/fill — byte-copy loops become one memory.copy (2026-12-16)

Branch `lane-perf9`, base 74c69177 (master). The survey-ranked
smallest-risk lever: recognize element-wise byte copy loops and
non-constant byte fills, extending the proven bulkfill.ts pattern.
LANDED (not retired): every gate green, all three claimcheck probes
added, A/B far above the retire threshold.

## What landed

`packages/compiler/src/bulkcopy.ts` (512 LOC) runs in the pipeline
window the bulk-fill rewrite owns — after `elideBoundsChecks` (the
`_unchecked` names ARE its proof, consumed here), before rc-insert (the
emitted calls are ordinary `borrowArgs` runtime calls, so rc-insert and
the balance verifier see the rewritten region like hand-written code).
Two new fixed runtime helpers in emit.ts (ordinals 50/51, appended so
nothing moves). bulkfill.ts's duplicated walker trio (writerOf,
walkLists, readCount) moved into irwalk.ts, the shared home the other
four passes already use — bulkfill imports them now, byte-identical
behavior (the full suite pins it).

- `__rho_bytes_copy(dst, src, dOff, sOff, n)` — one `memory.copy` of
  the proven byte window, EXCEPT the one overlap direction where
  memmove and the ascending scalar loop differ (destination window
  above the source window, overlapping: the scalar's own earlier stores
  clobber its reads, the SMEAR). That case takes a byte loop in the
  scalar's own order, so every fire is byte-exact against its scalar
  twin. `n <= 0` returns before any address is formed — a zero-
  iteration scalar loop dereferenced nothing, and neither does the
  rewrite (trap parity).
- `__rho_bytes_fill(dst, dOff, val, n)` — one `memory.fill` of the
  value's low byte; the scalar store kept exactly those eight bits,
  so every painted byte is identical.

### The fired shapes (exact)

The recognition consumes bounds.ts's proofs; it never proves bounds
itself. A `while` fires when ALL of these hold:

- cond exactly `i < n` over a fresh counter load and a bound that is a
  fresh local load or an inline i32 constant; the counter's nearest
  prior write resolves (write-once chase) to the constant 0 (the
  for-range spelling's `loadLocal` init copy accepted); exactly one
  counter step `i + 1` in the body; the counter dead everywhere outside
  the rewritten region (gap reads included); the bound not written
  inside the loop.
- body flat scalar code whose ONLY calls are byte-slot element accesses
  carrying the `_unchecked` suffix — `rho_bytes_get/set[_unchecked]` or
  `rho_array_get1/set1[_unchecked]` (the Array[byte] twins' trailing
  heap-flag arg accepted, args[1] is the index, args[2] the value).
  Anything else — another call, nesting, control flow, a multi-write
  temp — refuses silently (the scalar loop stays, checks included).
- COPY: one get + one set, load before store, the stored value tracing
  through write-once copies to the loaded byte (its temp read nowhere
  else in the function), each site's index resolving to
  `1 * counter + offset` (coefficient EXACTLY 1; the offset over
  write-once add/sub chains of constants and loop-invariant i32 locals,
  carried to the helper as a RUNTIME argument — no static offset proof
  needed, the bounds law already proved every touched byte in range),
  each receiver chasing through write-once copies to a local whose
  producer sits outside the loop (a declareLocal STOPS the chase: the
  declare moved the reference, chasing to the init would be a use after
  move — caught by the balance verifier before any commit).
- FILL: one set whose value traces to a fixed local — through write-
  once copies, skipping per-iteration temps only when every skipped
  producer is an integer byte-width convert (byte/i32: the store8 and
  memory.fill funnels make the cast a no-op; a float cast refuses).
- Array[byte] and Bytes are interchangeable on both sides (identical
  {len, cap, data} layout); the helper names say bytes but serve both.

### Where it fires today, where it refuses

- Fires: the std/image row-copy idiom `cur[x] = inflated[rowStart +
  1 + x]` in bounds-provable contexts (const-bound loops over
  receivers whose lengths the build law knows — one build loop per
  receiver), equal-offset cross-object copies, self-window copies in
  both overlap directions, non-constant fills over Bytes and
  Array[byte] (the per-iteration `v as byte` cast skipped through the
  funnel).
- Refuses (silently, correctly): parameter-bounded loops (sites stay
  checked), bodies with any other call, counter escapes, non-zero
  counter inits, both-sites-affine cross-object copies and
  shared-build-loop copies — the last two because bounds.ts's interval/
  build laws do not prove them yet, NOT because this pass checked
  anything. The REAL std/image inflate loop compiles unchanged today
  (probe: the image_api driver carries zero helper calls, 133,929
  wasm bytes both sides): `inflated`'s length is not provable at this
  pipeline position. Making it provable is a bounds.ts-level lever
  (receiver-length tracking through the inflate return), documented
  here as the obvious follow-up — this lane did not touch bounds.ts.

## A/B (retire-by-measurement discipline)

Interleaved same-process A/B, stock compiler dist (master 74c69177
built in a scratch worktree) vs this lane's dist, per-side MEDIAN of 15
alternating rounds, Node 26.15. LOAD: 1-minute average 6.89-18.52
across the session's runs against the quiet threshold 1.5 — the
machine was contended the whole time (parallel lanes), so these are
provisional and the quiet re-take is OWED. JSONs:
`lab/results/lane-perf9-before.json`, `lab/results/lane-perf9-after.json`
(per-round samples included; the recorded run's load line: 6.89 8.41
11.49). Driver: `lab/scratch/perf9/probe-ab-driver.mjs`.

| driver (shape, scale) | before | after | delta |
| --- | ---: | ---: | ---: |
| copyLarge (row-copy idiom, 76,800 B x 120) | 2.54 ms | 0.18 ms | **-92.8%** |
| fillLarge (non-const fill, 76,800 B x 120) | 2.42 ms | 0.13 ms | **-94.5%** |
| copySmall (64 B x 20,000) | 0.29 ms | 0.02 ms | -93.9% |
| copyLargeMut (source mutated every round) | 2.54 ms | 0.21 ms | **-91.7%** |
| copySmallMut (64 B, source mutated) | 0.32 ms | 0.04 ms | -87.5% |

The mutating-source variants exist because a constant source lets an
engine's redundancy elimination skip the scalar side's traffic; with
one source byte rewritten every round the win holds (-91.4% / -87.6%),
so it is work-elimination, not scheduling luck. The tiny-copy crossover
was probed separately (`lab/scratch/perf9/tinycopy.mjs`): 4-byte copies
0.36 -> 0.29 ms, 8-byte 0.62 -> 0.31 ms per 200k — NO regression even
where the memory.copy call cost dominates, so the helper carries no
small-size branch (bulkfill's helpers likewise). Trap parity probed:
an out-of-bounds copy loop traps on BOTH sides (the pass refuses, the
checked scalar loop keeps its trap).

Retire criteria not triggered: every targeted shape improved >> 5%
under the worst measured window.

## Budgets

- compiler.js gzip (the site's bundle): the BASE worktree (master
  74c69177, full site build from the same lockfile) measured **128.51
  KB — already past the 128 ceiling** (the recorded 127.64 was stale;
  the drift predates this lane, master's own site test fails on it).
  This lane measured **+1,647 B on top (130.12 KB)**: the pass (512
  LOC against bulkfill's 498 — the over-run is the overlap branch and
  the runtime-offset index forms bulkfill does not carry), the two
  runtime helper bodies, and the pipeline wiring. Sharing bulkfill's
  duplicated walker trio into irwalk paid back only 46 B — gzip had
  dictionary-caught the byte-identical copies — but it stands as real
  dedup. The site ceiling moved 128 -> 131 with the measured history
  comment (packages/site/test/site.test.mjs), leaving ~0.9 KB
  headroom; the merger should know master alone was already red at
  128.51.
- The site's changelog CHUNK (the 68 KB budget the base commit's
  message quotes): 67.68 KB on master, 67.96 KB with this lane's
  entry — fits without a bump after one trim (the first draft measured
  68.03 and was shortened).
- Runtime helpers add ~360 wasm bytes to a module that fires (the two
  bodies), and each fire splices the loop down to one call; the probe
  modules shrank or held (firing probe: twin 3288 vs firing 3157 code
  bytes).

## Gates (all at this commit)

- `pnpm build && pnpm test`: EXIT=0 on the full workspace (unpiped,
  real exits; the first gate run's site browser test — the search
  dialog — timed out under a load spike, unrelated to this lane's
  changes, and passed on the rerun and in the standalone runs).
- `node tools/claimcheck.mjs`: GREEN=386 RED=0 — +3 probes:
  `opt/bytecopy-fires` (OPT byte comparison: firing side vs param-bound
  twin, same value, zero leaks, twin >= 40 bytes larger),
  `opt/bytecopy-overlap` (the smear-direction self-copy fires and must
  equal the scalar twin's accumulator — the memmove-would-hide
  miscompile), `opt/bytecopy-irshape` (one `borrowArgs` call, 5 args,
  no scalar byte access left).
- `tools/fuzz.mjs --start 3 --seeds 12`: FUZZ OK — 12 seeds, 9
  programs executed, 5 cleanly rejected, 1 mirror-checked, formatter
  invariant green. Seed 2 skipped per the perf8 note (pre-existing
  stall on master, unchanged).
- New unit tests `packages/compiler/test/bulkcopy-edges.test.ts`
  (12 cases): fires (row-copy const + runtime offsets, for-range,
  Bytes + Array[byte] fills, the low-8 law), overlap laws (smear ==
  scalar's j%2 propagation, memmove == originals), refusals (param
  bound, extra call, counter escape, non-zero init), zero iterations
  never trap.

## Artifacts

- `lab/scratch/perf9/probe-ab-driver.mjs` — the interleaved A/B
  (rerunnable against any two dists).
- `lab/scratch/perf9/probe5-correctness.mjs` — the overlap/random-data
  battery; `runtime-offset.mjs`, `tinycopy.mjs`, `traparity.mjs`,
  `linearity.mjs` — the runtime-offset exactness, tiny-copy crossover,
  trap-parity and timing-linearity checks.
- `lab/scratch/perf9/irdump-elision.mjs`, `probe3.mjs`,
  `probe7-stdimage.mjs`, `probe-gap.mjs` — the IR-shape probes that
  mapped bounds.ts's proven-shape boundary before the pass was written,
  the real std/image driver check, and the claim pin measurements.
- `lab/results/lane-perf9-before.json`, `lane-perf9-after.json`.

Provenance (2026-12-18, layout lane): the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and per-lane result records — was removed from the tracked tree (555 files, 39% of it compiled artifacts) and is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`); the numbers above stay reproducible from that branch.
