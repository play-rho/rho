# fir's gap: the tap loop is not op-bound

Same-process interleaved A/B of three variants (fill / fill+tap / full
kernel; best of 12 rounds, contended machine) split the base compiler's
49.5 ms fir wall into:

| Loop | Base | With the transforms below | Delta |
| --- | ---: | ---: | ---: |
| fill (2^21 LCG pushes) | 2.6 ms | 2.6 ms | — |
| tap (67.1M f32 taps) | 24.4 ms | 24.6 ms | — |
| checksum (2.1M outputs) | 22.5 ms | ~0.5 ms | **-22 ms** |

The tap loop had already been strength-reduced and 2x-unrolled by the
codegen passes on record (46 -> 23 ops/tap); further instruction-count
work on it did NOT move its wall (see the finding below). The checksum loop was half the
kernel: per output it spelled the u32-widening idiom `b = bits as i64; if
bits < 0 { b += 4294967296 }`, and `bits` is a random f32's sign bit — the
`if` flips every iteration, ~50% mispredicted, on top of the extend/add
chain. The loop was branch-bound, not op-bound.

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

## Two reverted transforms — available, measured, guarded

The first cut with all four transforms measured 128.5 KB of compiler.js
gzip, and the site's bundle was pinned below 128 KB at the time, so the
two smallest transforms came back out to get under that pin. The revert
reason is retired: module size is not a goal, so the two transforms below
stand as available candidates for re-landing — measured, and guarded by
the unsound-shape laws on record. Those laws are also the reason the
surviving zeroExt scan's comments mention spans; any re-landing keeps
them.

1. **Accumulator-chain fusion** (skipStore + producer-less skipGet pairs):
   a run of `acc = acc + p` sums keeps the running value on the operand
   stack — 2 of the tap loop's ops/group. Two unsound shapes were found and
   refused, and their laws govern any future attempt: (a) INTERLEAVED
   accumulators (`n += 1; sum += c` unrolled) park deferred stack values on
   top of each other — the second chain's operand buries the first's; the
   span between a skipped store and its consumer may only park values
   folded into that consumer. (b) INTER-ACCUMULATOR transfer
   (`a = a + x; s = s + a`) never writes the head accumulator back — the
   run's last kept store must write acc, or the next head reads a stale
   local. With the fusion the group body measured 35 ops / 2 taps.
2. **While-condition inversion** (invertCmp): the if-less while's
   comparison producer emits inverted so the branch test drops its
   `i32.eqz` — 1 op per loop iteration in every kernel. Integers invert
   freely; floats only eq/ne (lt and ge disagree on NaN). Cost ~200 B of
   module for a ~2% tap-loop op win that the attribution says does not
   move the wall anyway (the finding below) — measure before expecting
   wall movement.

Re-landing either is a plain pass change again: the bundle-size constraint
that reverted them no longer applies. The two unsound-shape laws above are
the safety rail for whoever re-lands them.

## The finding: the tap loop is not op-bound

The walker sharing removed 8 of 46 ops/group (-17%) and the wall did not
move (24.4 -> 24.6 ms). The fill loop already showed this shape (40 ops/iter
at ~4.6 cycles); the tap loop's wall is set by the serial `acc = acc + c*x`
fadd chain plus two dependent loads per tap, which the bit-exactness law
forbids breaking (the kernel header pins the op order; reassociation changes
the checksum). Rust's reference pays the same chain in less wall — its
compiler schedules the 15.5-op body better than rho's 19-op body — so the
remaining tap gap (~1.5x on that loop) is a codegen-scheduling problem, not
an instruction-count one. The cheap wins are spent; the next fir lever is
compiler scheduling quality (or an f32 element slot, which changes the
representation, not the chain).

## Artifacts and provenance

The scratch tree this note cites — its harnesses, A/B drivers, repro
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
