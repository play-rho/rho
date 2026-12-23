# opcode coverage: what the emitter writes now (item 96)

The emitter's instruction vocabulary against the engines' offer, after
item 96's landed shapes, with each family's state and the remainder's
floor. The A/B record is `lab/results/opcodes.json`; the emit pins are
`packages/compiler/test/instruction-coverage.test.ts` (bytes and runs),
the scan pin re-record (`scan.test.ts`), and the atomic surface's driver
(`std/tests/atomic_api.rho` through `tools/threads.test.mjs`).

## Landed

- **Signed narrow reductions** — `i32.extend8_s`/`i32.extend16_s`
  (0xC0/0xC1), one instruction where `const N; shl; const N; shr_s`
  spelled four. Every signed narrow cast site and every binop-law mask
  that reduces from 8/16 bits takes the extend; the values are the same
  two's-complement readings, bit-identical by construction. The i64
  twins have no production site (the narrow types are i32 words).
- **Enum-match switch dispatch** — an IR `switch` node the lowering
  emits when every pre-terminator arm is a payload-free variant pattern
  (no guard) whose tags are contiguous and the terminator is the
  wildcard (or nothing: a non-exhaustive match's fallthrough is the
  same `unreachable` the chain spells). The emitter spells it as one
  `br_table` over one nested void block per target — the shared exit,
  the fallback, the cases innermost-first — with every tag outside the
  case set routed to the fallback (no bounds check either side; the
  tag is the scrutinee's own clean index). Sparse matches stay on the
  chain path: more than eight default-fill entries below the base tag
  refuses the shape. The node is threaded through every IR walker
  (bounds, constprop's N+1-arm merge, RC insert/verify, inline,
  tailrec, devirt, unroll/unswitch/vec/strength/hoist, the emit plan,
  scan, reach). The chain keeps everything else (payload patterns,
  guards, sparse tags) and its O(N) law.
- **Constant splats** — a splat whose operand the plan serves as a
  constant emits the whole vector as one `v128.const` (0xFD 12), the
  lane value replicated little-endian across the sixteen payload
  bytes. The scanner decodes the literal (its immediate walk reads the
  raw sixteen), and `scan.test.ts`'s re-recorded sweep holds both
  halves: 12 occurs (the decode arm is live), `i8x16.shuffle` (13)
  still never occurs. The engines constant-fold through the literal on
  every tier.
- **Identity conversion pairs** — `(a as i64) as i32` and every
  widen-to-64-then-read-32-bits-back chain folds to the second
  convert's own effect on the original word (`FnPlan.pairFold`): the
  extend is dead, the second convert re-emits as a plain read of the
  original source. Both the signed and the unsigned 64-bit extension
  preserve every bit the wrap and masks read back, so the fold is
  bit-identical by construction.
- **The temp-IR diet's adjacent stack ride** — a producer whose sole
  read is the adjacent next instruction's condition, store source or
  return source loses its trailing `local.set`, and the consumer loses
  its `local.get` (the value rides the operand stack one step; the
  while-condition fold's straight-line twin, riding the same
  `deferSet`/`skipGet` machinery, `local.tee`-shaped but never
  touching the local). The `if` shape joins the while shape the tree
  already rode.
- **The atomic rmw family and wait64** (std/atomic) — `sub/and/or/
  xor/xchg` in both widths (every one answering the OLD value, one
  0xFE instruction each: 0x25/0x26, 0x2c/0x2d, 0x33/0x34, 0x3a/0x3b,
  0x41/0x42 — the full-width run heads; the sub-width forms stay
  unwritten) and `memory.atomic.wait64` (0x02) as `pollI64`/
  `AtomicI64.poll`, so the wide cell parks on the i64 word itself.

## The SIMD families (landed, the item's second half)

The std/simd families — `f64x2`, `i16x8`, `i8x16`, `i64x2`, the
compare family, `bitselect`, the convert/trunc_sat/rounding families,
the extended loads, and `i32x4.dot_i16x8_s` — are landed end to end:
one intrinsic name per op through `checker/surfaces.ts`'s method
tables (~120 names), the lowering's shape dispatch over
`SIMD_V128_METHODS` (bin/shift/un/extract/replace/select/shuffle), the
emitter's 0xFD encodings keyed on the IR's snake-case op names, the
`std/simd` wrappers with their determinism notes, the emit/run pins in
`instruction-coverage.test.ts` (one kernel per family: bytes census
plus an exact-answer run), and the lab A/B in
`lab/results/opcodes.json`'s families block (the f64 mix kernel for
`f64x2`, the audio limiter for `i16x8`, the Bytes codec for `i8x16`,
the nn dot for `dot_i16x8_s` — each row's twins answer byte-identical
stdout).

The auto-vectorizer widened where the loop's lane types say so:
`Array[f64]` element loops map onto the `f64x2` windows (stride 2),
`Array[i64]` loops onto the `i64x2` windows, and the Bytes wrap ops
carry their exact `i8x16` lane map (the scalar byte op wraps at 8
bits, and so does `i8x16.add/sub` per lane) for the day item 99's
push-built length tracking lands — the Bytes candidates still refuse
on that law, which is the widened pin's stated reason. The widened
ops' remainder (the lane-simd96 landing): the shifts — scalar `<<`/
`>>` over i32 windows ride the `i32x4` shifts and over i64 windows
the `i64x2` shifts, for a constant or a write-once-local count (the
count is the lane instruction's scalar i32 operand; an i64 count slot
wraps to it first — exact, the lane shift takes the count modulo 64
and 64 divides 2^32; over Bytes the count must be constant with
`count & 31 < 8` and the signed byte shift refuses — the lane reads
0x80 as negative i8); the rounding family — scalar
ceil/floor/trunc/nearest over f32/f64 windows are the scalar IEEE op
per lane, bit-identical to the twin. Two refusals the widening wrote
down: a narrow-law op on a word-slot narrow array (u16/i16/i8 — the
scalar op masks at production, the lane vocabulary has no 16-bit mask,
and the rewrite stored unmasked words until this law) refuses, pinned
with the run the masked twin answers (60000 + 10000 stays 4464); and
a shift count that is the counter or any per-iteration operand
refuses (no varying-lane shape). The scanned stretch also admits
`rho_array_get8f` now — its set twin was listed and its get twin was
not, and the missing call silently kept every later candidate in the
function scalar. The widened ops' A/B is
`lab/results/vec-widened.json` (harness `lab/vec-widened-ab.mjs`, the
era-free vec-autovec shape: the len-bound spelling fires, the
const-bound twin refuses, stdout bit-equality on V8 and wasmtime,
kernel-only ratios by the zero-rep base). The compares
answer the wasm lane masks (all-ones/all-zeros per lane); the
saturating ops clamp at the family's lane width; `narrow` truncates
with saturation (the receiver's lanes give the low half, the
argument's the high); the extended loads widen an 8-byte window into
the wide lanes (loads only — the proposal has no extended stores); the
dot pairs the i16 products and sums adjacent pairs into i32 lanes.

Wide arithmetic (`i64.mul_wide_s`) stays deferred, now with its record:
`lab/results/wide-arithmetic.json` (harness
`lab/wide-arithmetic-probe.mjs`) measured the engine census — no tier in
`features.ts`, Node's V8 refusing every candidate `0xFC` subopcode at
validation, wasmtime 40 naming each one unknown (`i64.div_s` control
answering on both, pinning the harness), no browser shipping the
proposal — so the measure-against-`i64.div_s` question cannot be taken
on this machine and the row closes until a tier exists in `features.ts`
AND a reachable engine carries the opcodes.

## Determinism notes

- The extend instructions and the switch dispatch are bit-identical
  rewrites (the extends read the same two's-complement word; the
  dispatch picks the same arm) — nothing observable moved.
- `v128.const` stores the same lane value the splat produced; the
  literal is data, so consumers read identical vectors.
- The stack ride removes instructions positionally, never reorders:
  every value is bit-identical, and the off-tier build moves only by
  the folds' own byte deltas (the byte-identity pins carry each
  module's delta with the mover named).
