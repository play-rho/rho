# fir: the tap loop's transforms, and the scheduling answer (no-go)

The fir kernel's wall decomposed by same-process interleaved loop
attribution (fill / fill+tap / full; best of 12 rounds, contended
machine), then each part asked what would move it. The transforms below
took the checksum loop; the tap loop refused every lever, including the
mandated instruction-scheduling probe, and this note is the one record
of both questions.

| Loop | Base | With the transforms below | Delta |
| --- | ---: | ---: | ---: |
| fill (2^21 LCG pushes) | 2.6 ms | 2.6 ms | — |
| tap (67.1M f32 taps) | 24.4 ms | 24.6 ms | — |
| checksum (2.1M outputs) | 22.5 ms | ~0.5 ms | **-22 ms** |

The tap loop had already been strength-reduced and 2x-unrolled by the
codegen passes on record (46 -> 23 ops/tap); further instruction-count
work on it did NOT move its wall (the finding below). The checksum loop
was half the kernel: per output it spelled the u32-widening idiom
`b = bits as i64; if bits < 0 { b += 4294967296 }`, and `bits` is a
random f32's sign bit — the `if` flips every iteration, ~50%
mispredicted, on top of the extend/add chain. The loop was branch-bound,
not op-bound.

## The sign-fix fold (emit plan `zeroExt` + `skipInstr`)

The idiom above IS `i64.extend_i32_u`: sext plus the conditional 2^32 add.
The plan scan matches the convert, the write-once copy chain of its result,
the `lt x, const 0` (rhs chased through write-once producers), and an `if`
whose then-branch is exactly [const 2^32, add, storeLocal] with an empty
else — and then does not emit the comparison, the zero constant or the
branch at all. Purely positional deletions, never a reorder, so every
value stays bit-identical (zext(x) = sext(x) + (x<0 ? 2^32 : 0) for every
i32). Guard rails: anything reading the value local before the if (it
would see the pre-fold sext) refuses; a gap instruction writing x or the
value local refuses.

## Walker sharing (strength.ts, ir.ts `addrOffset`)

Element sites whose address forms differ only by a constant share one
loop-carried address register, the delta folded into the load/store memarg
offset. The group register is anchored at the group's SMALLEST constant so
every offset is non-negative: a memarg offset is a u32 the engine adds
WITHOUT 2^32 wraparound (a wrapped-negative offset=0xFFFFFFFC reads ~4 GiB
ahead and traps — the lab goldens catch exactly this). fir's tap loop walks
2 registers where 4 did; the memarg-offset form is also why the second tap
of each pair costs no address arithmetic.

Net emitted shape for the tap loop's group body: 38 ops / 2 taps (was 46):
condition 5, two taps x 10 (load cs, load xs, mul, get acc, add, set acc),
counter 4, TWO walker bumps 8, br 1. Module bytes 4953 -> 4875.

## Two transforms on the current pass architecture

Module size is not a goal, so both transforms below ride
the current pass architecture (the const-at-use reader
index and the frozen-copy law's strength resolve included), with the
unsound-shape laws encoded in the plan scan itself.

1. **Accumulator-chain fusion** (skipStore + producer-less skipGet pairs):
   a run of `acc = acc + p` sums keeps the running value on the operand
   stack. Two unsound shapes are on record and their laws ARE the scan's
   guards: (a) INTERLEAVED accumulators (`n += 1; sum += c` unrolled) park
   deferred stack values on top of each other — the operand stack is LIFO
   across chains, so the span between a skipped store and its consumer may
   only park values folded into that consumer (the scan walks each span and
   requires every deferred instruction in it to reach the next member
   through its single-reader chain, and every plain instruction in it to be
   emission-neutral and consume no parked value); (b) INTER-ACCUMULATOR
   transfer (`a = a + x; s = s + a`) matches the next-member shape through
   the commutative rhs but its tail store writes the OTHER accumulator —
   the scan requires the tail store to write the same accumulator the head
   store writes. Discovery is structural; the span laws read the final
   candidate set through a drop-and-revalidate fixpoint (a later step can
   skip a store inside an earlier step's span).
2. **While-condition inversion** (invertCmp): the if-less while's
   comparison producer emits inverted so the branch test drops its
   `i32.eqz` — 1 op per loop iteration in every kernel. Integers invert
   freely (signed and unsigned: `ult` is the exact negation of `uge`);
   floats only eq/ne (lt and ge disagree on NaN — the NaN-entry probe
   opt/condinvert-nan-refused pins the loop answering zero trips, where a
   wrongly inverted lt would spin).

The current-architecture measurements (the fir tap loop is FULLY unrolled —
the constant-trip unroll dissolves the inner 32-tap loop into straight-line
copies — so the chain is 32 members per sample loop, 31 fused boundaries):

| Kernel | module bytes | emitted ops | per-loop |
| --- | ---: | ---: | ---: |
| fir | 5877 -> 5748 (-129) | 2387 -> 2320 (-67) | tap loop 360 -> 297 ops/iter (31 boundaries x 2 + 1 eqz) |
| luma | 4754 -> 4749 (-5) | 2107 -> 2102 (-5) | 5 loop tests inverted |
| fnv | 4500 -> 4496 (-4) | 1967 -> 1963 (-4) | 4 loop tests inverted |
| mandel | 3885 -> 3883 (-2) | 1666 -> 1664 (-2) | 2 loop tests inverted |

fir's tap core per tap: `load cs, load xs, mul, get acc, add, set acc`
(8 emitted ops with the two address-register pushes) -> `load cs, load xs,
mul, add` (6) — the accumulator rides the operand stack between taps.
The loop test: `lt_s, eqz, br_if` -> `ge_s, br_if`. All four kernels'
checksums are bit-identical pre/post (fir 140155835816922, luma 32895964
and mandel 1562711 against the JS oracles at the small sizes; fnv's
printed digest identical pre/post). Compiler bundle bytes recorded as a
fact, never a goal: the site's compiler.js grows 202344 -> 203391 gzip
(+1047 B — the span-law machinery costs more than a discovery-only
scan of the pair, priced at ~534 B). Compile CPU on the 4-kernel
battery is within contention noise (interleaved A/B min-of-3 ~38 ms
before, ~37-47 ms after).

**Forensic correction to the record**: the reverted cut encoded neither
refusal its claim promised. Rebuilding the pre-revert tree and running
the shapes through it: the transfer shape MISCOMPILED (`a += 2; s += a`
over 7 trips answered 14 — a stale `a` — where the spelling demands 56),
and the interleaved shape never formed in that tree (no unroll fired on
it), so its refusal was never exercised. The laws above are now pinned as
claims: opt/acc-transfer-refused (126, the exact shape the old build got
wrong), opt/acc-interleave-refused (39), opt/accfuse-fires (twin byte gap,
pinned at 100; measured 225), opt/condinvert-fires (float-lt twin keeps
its eqz, pinned at 12; measured 23), opt/condinvert-nan-refused (0 trips),
plus the compile-shape pins in packages/compiler/test/acc-chain-invert.test.ts
(the fused one-get/one-set shape, the f32 rounding law across the ride,
both refusals' un-fused local traffic).

## The finding: the tap loop is not op-bound

The walker sharing removed 8 of 46 ops/group (-17%) and the wall did not
move (24.4 -> 24.6 ms). The fill loop already showed this shape (40 ops/iter
at ~4.6 cycles); the tap loop's wall is set by the serial `acc = acc + c*x`
fadd chain plus two dependent loads per tap, which the bit-exactness law
forbids breaking (the kernel header pins the op order; reassociation changes
the checksum). Rust's reference pays the same chain in less wall — its
compiler schedules the 15.5-op body better than rho's 19-op body — so the
remaining tap gap (~1.5x on that loop) reads as a codegen-scheduling
problem, not an instruction-count one. The cheap wins are spent; the next
fir lever looks like compiler scheduling quality (or an f32 element slot,
which changes the representation, not the chain).

## The scheduling probe: the hand-scheduled tap loop answers no-go

That closing line was the mandated probe's question, and the probe
answers NO-GO: the fir tap loop — fully unrolled by the constant-trip
unroll into 32 straight-line tap groups inside the sample-loop body —
was hand-scheduled the way the pass would schedule it, at five depths,
and the wall is measured wall-neutral on every engine and every tier the
pass names, including V8's baseline tier with tier-up disabled; the only
measurable scheduling effect is the parking cost a real pass would pay.
The question closes on this record, and the premise that named it was
stale: the finding above was written against the pre-fusion compiler (a
19-op body against Rust's 15.5-op one); the acc-chain fusion and the
walker sharing are in (the transforms above), and fir is at rho ÷ Rust
0.60 in the 2026-12-19 baseline. What the probe adds is the mechanism:
the tap loop's body after today's pipeline is 224 straight-line
instructions with 64 loads that are all independent of the one serial
`acc = acc + c·x` f32 chain the bit-exactness law pins. The hardware's
out-of-order window spans the whole body, so every load issues as early
as its data allows regardless of where the emitter put it — load latency
was already hidden by the CPU, not by the emitted order, and the wall is
the chain itself. V8's TurboFan (which OSRs the hot loop within the first
outer iterations) and wasmtime's Cranelift (which runs the emitted order
as-is) agree with Liftoff-locked V8: reordering the loads changes no
engine's wall.

The hand schedule (`lab/sched/run.mjs`) compiles `lab/kernels/fir.rho`,
finds the tap stream (the 32 groups of `[const, get, const, get, mul,
add, storeLocal acc]` inside the sample loop's while body — the emitted
instruction list after the whole pipeline), and reorders it exactly as
the pass would: each tap's two element loads (pure
`rho_array_get_unchecked_b` sites on hoisted walker pointers, `addrNoIdx`,
no store anywhere in the stream) move D tap groups ahead of their
`mul`/`add` consumers, D in {2, 4, 8, 16, 31}. The acc chain's op order
is untouched, so the checksum is pinned bit-identical by construction and
asserted identical at runtime: every variant prints
`checksum 4483884111405158`, the committed golden. The transform refuses
shapes outside the pass's laws (a store in a moved group would breach the
memory law, a trapping binop the trap-parity law) — fir's stream trips
neither. Emission cost of the move, as the pass would pay it: each moved
load-pair parks its value in its dst local across the move (`local.set`
at the load, `local.get` at the `mul`), +12 module bytes per moved pair
(d2 +360, d4 +336, d8 +288, d16 +192, d31 +12 over the base 7,753). The
emit-time acc-chain ride survives the moved gets — its span law reads
them as emission-neutral — so no variant loses the fused accumulator.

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

**Provenance across the master merge.** The committed records were
taken at the pre-merge build; the merge (which brought the numeric
levers) compiles fir to byte-identical modules — the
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

The verdict, by the rule the probe declared (GO required a median and
floor ratio <= 0.97 at some depth): the best variant holds 1.000 on both
V8 legs, and the one engine that honors emission order shows no
sustained win while its deep parkings regress. The pass's complexity —
the trap-parity and memory-law audits, the operand-stack parking and its
fusion interaction, the hot-function gate — buys a measured zero on the
kernel that motivated the question. The "f32 element slot" alternative
remains unmeasured.

Re-running the probe: `pnpm build && node lab/sched/run.mjs` (`--smoke`
skips timing; `--wasmtime 6` adds the spawn leg; `--out` records beside
the committed file). The Liftoff-locked leg rides
`node --no-wasm-tier-up lab/sched/run.mjs`.

## Artifacts and provenance

The transforms' scratch tree — its harnesses, A/B drivers, repro
fixtures and result records — is not part of the tracked tree; it is
preserved in full on the branch `backup/lab-scratch-2026-12` (branched at
`ec75d7b3`), and the numbers above stay reproducible from that branch.

- `backup/lab-scratch-2026-12:lab/scratch/perf8/attr.mjs` — the interleaved
  loop attribution (fill / fill+tap / full), rerunnable against any
  compiler build.
- `backup/lab-scratch-2026-12:lab/scratch/perf8/attr-fill.rho`,
  `attr-fill-tap.rho` — the variants.
- `backup/lab-scratch-2026-12:lab/scratch/perf8/irdump-full.mjs` — IR dump
  after the FULL pipeline (lab/scratch/irdump.mjs on the same branch stops
  before unroll/strength/coalesce).
- `backup/lab-scratch-2026-12:lab/scratch/perf8/results-perf8-provisional.json`
  — the measurement run.
