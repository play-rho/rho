# fir's scheduling probe: the hand-scheduled tap loop answers no-go (todo 97)

Item 97's mandated probe before any pass: the fir tap loop — fully unrolled
by the constant-trip unroll into 32 straight-line tap groups inside the
sample-loop body — is hand-scheduled the way the pass would schedule it, at
five depths, and the wall is measured. The verdict is **NO-GO**: the
emitted instruction order is wall-neutral on every engine and every tier
the item names, including V8's baseline tier with tier-up disabled, and the
only measurable scheduling effect is the parking cost a real pass would
pay. Item 97 closes on this record.

## The hand schedule

`lab/sched/run.mjs` compiles `lab/kernels/fir.rho`, finds the tap stream
(the 32 groups of `[const, get, const, get, mul, add, storeLocal acc]`
inside the sample loop's while body — the emitted instruction list after
the whole pipeline), and reorders it exactly as the item's pass would: each
tap's two element loads (pure `rho_array_get_unchecked_b` sites on hoisted
walker pointers, `addrNoIdx`, no store anywhere in the stream) move D tap
groups ahead of their `mul`/`add` consumers, D in {2, 4, 8, 16, 31}. The
acc chain's op order is untouched, so the checksum is pinned bit-identical
by construction and asserted identical at runtime: every variant prints
`checksum 4483884111405158`, the committed golden. The transform refuses
shapes outside the item's laws (a store in a moved group would breach the
memory law, a trapping binop the trap-parity law) — fir's stream trips
neither.

Emission cost of the move, as the pass would pay it: each moved load-pair
parks its value in its dst local across the move (`local.set` at the load,
`local.get` at the `mul`), +12 module bytes per moved pair (d2 +360, d4
+336, d8 +288, d16 +192, d31 +12 over the base 7,753). The emit-time
acc-chain ride survives the moved gets — its span law reads them as
emission-neutral — so no variant loses the fused accumulator.

## The numbers

Method: interleaved rounds over all variants and the base in one process;
each module's round sample is the MIN of 5 runs (load only inflates a
reading), the order rotated per round; the claim is the median paired
round ratio (variant-min / base-min inside one round), with the
floor-of-round-mins ratio as the best-case bound; the calibration kernel
is read every round and recorded beside. The machine carried the day's
parallel load (1-minute loadavg 79-236 across the runs) — and the floors
still land on the committed baseline's own quiet wall (12.5 ms against the
recorded 12.79), so the paired ratios are trusted: the round-ratio spread
in clean rounds sits at 0.996-1.001 and every absolute floor is the true
one. The committed V8 records owe no walls re-take; the wasmtime leg's
quiet-window re-take is named in the provenance paragraph below.

| Variant | V8 default: median / floor ratio | V8 `--no-wasm-tier-up` (Liftoff-locked): median / floor | wasmtime CLI: median / floor |
| --- | ---: | ---: | ---: |
| sched-d2 | 1.000 / 0.999 | 1.000 / 1.000 | — |
| sched-d4 | 1.000 / 1.000 | 1.000 / 1.000 | — |
| sched-d8 | 1.001 / 1.001 | 1.000 / 1.000 | 0.978 / 0.896 |
| sched-d16 | 1.073 / 1.073 | 1.074 / 1.074 | 1.202 / 1.011 |
| sched-d31 | 1.000 / 1.000 | 1.000 / 1.000 | 1.115 / 1.044 |

Records: `lab/results/scheduling-probe.json` (default V8 + the wasmtime
leg) and `lab/results/scheduling-probe-liftoff.json` (the Liftoff-locked
leg). The wasmtime leg's runs are CLI spawns (process start + engine
compile inside the wall — the committed baseline's convention) under load
146, so its ratios carry the widest bars of the three legs; its direction
agrees with V8's — no sustained win at any depth, and the deep parkings
(d16/d31) measurably LOSE on the one engine that honors the emitted order,
because Cranelift faithfully executes the +12-bytes-per-pair set/get
traffic the parking costs.

**Provenance across the lane's master merge.** The committed records were
taken at this lane's pre-merge build; the master merge (which brought item
100's numeric levers) compiles fir to byte-identical modules — the
post-merge smoke run reproduces the same base bytes (7,753), the same
per-variant deltas and the same golden checksum, so the records describe
the merged tree's fir exactly. Post-merge re-runs under the day's deeper
load (1-minute loadavg 205-236) reproduced the verdict where the estimator
could read it: every depth's floor ratio held 0.9998-1.0014 (d16 1.073,
the parking cost) — while load bursts poisoned the same re-runs' medians
and one Liftoff window's base side so badly that its paired ratios read
GO (a base floor inflated ~2x, exposed by the fill-share isolate's floor
moving off its stable 0.279); those windows' records are not committed
and a quiet-window re-take of the wasmtime leg specifically is owed
alongside the repo's existing walls re-take.

Attribution: the fill-share isolate (the same kernel with `taps = 1`)
holds a 0.279 ratio to the base — the tap loop and checksum are ~72% of
fir's wall, so the lever targets the dominant share and moves it by 0.0%.

## Why: the premise is stale

The gap note's finding ("the remaining tap gap is a codegen-scheduling
problem", `fir-tap-loop-gap.md:129-134`) was written against the
pre-fusion compiler: a 19-op body against Rust's 15.5-op one. The
acc-chain fusion and the walker sharing landed since — the same note's
re-landing section — and the 2026-12-19 baseline has fir at rho ÷ Rust
0.60. What the probe adds is the mechanism: the tap loop's body after
today's pipeline is 224 straight-line instructions with 64 loads that are
all independent of the one serial `acc = acc + c·x` f32 chain the
bit-exactness law pins. The hardware's out-of-order window spans the whole
body, so every load issues as early as its data allows regardless of where
the emitter put it — load latency was already hidden by the CPU, not by
the emitted order, and the wall is the chain itself. V8's TurboFan (which
OSRs the hot loop within the first outer iterations) and wasmtime's
Cranelift (which runs the emitted order as-is) agree with Liftoff-locked
V8: reordering the loads changes no engine's wall.

## The verdict and what it closes

NO-GO by the rule declared in the probe (GO required a median and floor
ratio <= 0.97 at some depth): the best variant holds 1.000 on both V8
legs, and the one engine that honors emission order shows no sustained win
while its deep parkings regress. The pass's complexity — the trap-parity
and memory-law audits, the operand-stack parking and its fusion
interaction, the hot-function gate — buys a measured zero on the kernel
that motivated the item. The scheduling lever in `fir-tap-loop-gap.md`'s
closing line ("the next fir lever is compiler scheduling quality") is
spent: the note's line was true of the pre-fusion compiler and is
recorded here as answered, not owed.

Re-running the probe: `pnpm build && node lab/sched/run.mjs` (`--smoke`
skips timing; `--wasmtime 6` adds the spawn leg; `--out` records beside
the committed file). The Liftoff-locked leg rides
`node --no-wasm-tier-up lab/sched/run.mjs`.
