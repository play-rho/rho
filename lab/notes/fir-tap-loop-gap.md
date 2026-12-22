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

## Two reverted transforms — re-landed (2026-12-19)

The first cut with all four transforms measured 128.5 KB of compiler.js
gzip, and the site's bundle was pinned below 128 KB at the time, so the
two smallest transforms came back out to get under that pin. The revert
reason is retired: module size is not a goal, so both transforms below
are re-landed on the current pass architecture (the const-at-use reader
index and the frozen-copy law's strength resolve landed since), with the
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

Re-landing measurements (the fir tap loop is now FULLY unrolled — the
constant-trip unroll dissolved the inner 32-tap loop into straight-line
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
(+1047 B — the span-law machinery costs more than the first cut's
discovery-only scan, whose revert message priced the pair at ~534 B).
Compile CPU on the 4-kernel battery is within contention noise
(interleaved A/B min-of-3 ~38 ms before, ~37-47 ms after).

**Forensic correction to the record**: the first cut's commit message said
both unsound shapes were "found and refused before landing", but the code
that shipped encoded neither. Rebuilding the pre-revert tree and running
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
remaining tap gap (~1.5x on that loop) is a codegen-scheduling problem, not
an instruction-count one. The cheap wins are spent; the next fir lever is
compiler scheduling quality (or an f32 element slot, which changes the
representation, not the chain).

**Postscript (2026-12-23, todo 97's probe):** the scheduling lever above
was measured and answered no-go — the acc-chain fusion and walker sharing
of this note's re-landing had already spent it (fir's rho ÷ Rust is 0.60
in the 2026-12-19 baseline), and the hand-scheduled tap loop
(`lab/notes/fir-scheduling-probe.md`) holds ratio 1.000 at every scheduling
depth on V8 default, V8 Liftoff-locked and wasmtime. The 224-instruction
unrolled body hides its 64 independent loads in the hardware's
out-of-order window on every engine; the wall is the chain itself. The
"f32 element slot" alternative remains unmeasured.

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
