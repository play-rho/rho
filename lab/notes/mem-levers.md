# Allocator size classes: the fine band, its refused first attempt, and the standing refusals

## The fine band (landed)

The allocator before the fine band used 28 power-of-two size classes
(16 B .. 2 GiB).
Small heap objects — strings above all, whose request is `align8(20 + len)` and
therefore hits every 8-aligned size — paid up to ~49% rounding waste at each
class top (a 21-char string needs 41 B and got a 64 B block). The landed law:
two-bit-granularity classes below 256 B (8-byte steps 16..56, 16-byte steps
64..128, then 160/192/224), powers of two 256 B..32 MiB above — 32 classes,
head table 3712..3840, drop-stack cells relocated into the reserved band at
3864..3876 (trap record and pool untouched; ir.ts memory map updated).

ONE classification law: the `emitSizeClassIndex` ladder inlined at the hot pop
probes (`rho_alloc` / `rho_raw_alloc`), shared as two cold runtime helpers —
`__rho_class_size` for the bump paths, `__rho_class_index` for every free-list
push site — so a stated size and the reservation it rode in with always land
in the same class. `rho_array_push`'s BYTE-slot realloc push guards
`cap >= 16` explicitly, like `rho_bytes_push` and the drop walk's bytes branch.

**Final numbers** (pages, peak — load-independent; before = the pre-fine-band
allocator re-measured, after = the fine band; `lab/results/memsurvey-fineband.json`):

| Case | Before | After | Delta |
|---|---|---|---|
| live-str21-100k (100k x 21-char strings) | 158 pages | 112 pages | −29% |
| live-str46-100k | 247 | 166 | −33% |
| live-str109-100k | 544 | 361 | −34% |
| live-arr-empty-50k (obj 24 exact vs 32) | 73 | 69 | −8 B/array |
| live-struct3-50k (24 B request hits the 24 class) | 46 | 50 | sawtooth-swallowed |
| live-map-empty-50k | 158 | 158 | ±0 (map obj + table already exact classes) |
| churn-mixed-200k / soak-strings-200k | 0 pages | 0 pages | ±0 (already flat) |

**Module sizes:** fir wasm measured 4953 B against the pre-lever 4695 B —
the two shared helpers cost ~260 B of module bytes, and the push sites shed
their inlined copies in exchange; mandel/luma/fnv and compiler.js gzip were
re-checked after the lever and no size regression was recorded. The body-count pins in
emit-demand.test.ts / inline-access.test.ts moved +1/+2 for the two new helper
bodies. Byte-exact staircase verified through the ABI microscope: len
0–4/5–12/13–20/21–28/29–36/37–44/45–60/61–76/77–92/93–108/109–129 land in
24/32/40/48/56/64/80/96/112/128/160 B blocks, and every reuse/no-split/
zeroing/alignment check stays green.

## The refused first attempt — and the corruption it exposed

The fine band was first built while the `rho_str_concat_n` bug below was still
present; every variant of it — with or without shared-helper calls for the
class math, 28 or 32 classes, either drop-cell placement — corrupted the same
repro. Its measured wins were the same as the landed lever's:

| Case | Before | After | Delta |
|---|---|---|---|
| live-str21-100k | 158 pages | 112 pages | −29% |
| live-str46-100k | 247 | 166 | −33% |
| live-str109-100k | 544 | 361 | −34% |
| live-arr-empty-50k | 73 | 69 | −8 B/array |
| live-struct3-50k | 46 | 50 | −8 B/struct (swallowed by page sawtooth) |
| live-map-empty-50k | 158 | 158 | ±0 |
| churn-mixed-200k / soak-strings-200k | 0 pages | 0 pages | ±0 |
| sanity-kernel wall (200k mixed ops) | 9.7 ms | 10.0 ms | +3% — noise on a loaded machine |

Byte-exact staircase after the lever: worst-case waste drops from ~49% to
18.75% for every request ≤ 256 B. All single-run reuse / no-split / zeroing /
alignment checks stayed green in every variant.

**Why that attempt was refused: it corrupted cross-run reuse.** All in-run
probes were green, but the std text suite fails with
`__rho_live_objects() == 1` after `main()` — intermittently at first, then
deterministically — and a minimal repro kills it:

```
node -e "
import('packages/compiler/dist/src/index.js').then(async (m) => {
  const fs = require('node:fs');
  const project = m.compileProject(fs.readFileSync('std/tests/text_api.rho', 'utf8'), {
    path: 'std/tests/text_api.rho',
    resolve: (p) => { try { return fs.readFileSync('std/tests/' + p, 'utf8'); } catch { return null; } },
  });
  const inst = await m.instantiateRho(project.result.wasm.slice(), () => {});
  inst.exports.main();          // run 1: returns clean, live_objects == 0
  inst.exports.main();          // run 2: memory access out of bounds
});
"
```
(second `main()` traps inside `__rho_drop_child` — the disposal walk follows a
child pointer whose bytes are a retired STRING's payload (`"195 "` = 0x20353931
read as a pointer). Run 1's retired blocks sit on the fine-band free lists;
run 2's pops hand a buffer to a new owner while a live reference to the same
region still exists — i.e. a buffer was recycled while still live, or a push
stated a size whose class did not match its bump reservation. The pre-fine-band
allocator passes this double-run shape 6/6; every early variant corrupts it.)

Push-site bisection first (abandoning the string object push alone made every
early variant pass the double-run repro), then a temporary wasm-level
alloc/pop/push trace with a replay asserting the per-block laws found exactly
one violation: `push(ptr, stated 32)` for a block born at 24 B — the dying
string reading `len 4, cap 5` (the four-digit interpolation `"1300"`).

**Root cause — not an allocator site at all.** `rho_str_concat_n`'s ASCII-flag
accumulator (`emitRhoStrConcatNBody`) was initialized to 1, digit pieces never
touch it, and char pieces AND a bare 0/1 predicate — so every all-scalar
interpolation stored `total | 1` into the capacity word: an even byte total
claimed one capacity byte more than it allocated. The power-of-two classes
swallowed that silently: `align8(20 + len)` and `align8(21 + len)` always land
in the same power-of-two class, so the drop walk's size recovery
(`align8(20 + cap)`) stated the block's own class and the free lists never
noticed. The fine band's 8-byte steps resolve the difference:
`align8(20 + 4) = 24` is the 24 B class, `align8(20 + 5) = 32` is the 32 B
class — the 24 B string block was listed at 32, a later 32 B request popped
it, and the reuse zero range spilled 8 bytes into the next block. Run 1 zeroed
a queued block's RC header, so one block never reached a free list
(`__rho_live_objects() == 1`); run 2 walked a chain whose link word was a
retired string's payload — the `__rho_drop_child` trap. Deterministic per
module bytes because the corrupting pattern is. (Latent on the pre-fine-band
allocator: the mismatch additionally needs `align8(20 + len)` to sit exactly
on a power-of-two boundary plus a matching later request — never fired in the
suite.)

**The fix.** The accumulator holds the flag in bit 31 throughout: initialized
to `STR_ASCII_FLAG`, the char piece shifts its `cp < 0x80` predicate into
bit 31 before the AND; every other construction site already carried the flag
form.

**Guards.** `tools/claimcheck.mjs` carries two claims for this lever:
- `mem/reentry-reuse` (TWICE kind): `main()` runs twice on one instance; both
  runs must return the same value, end leak-free, and NOT grow linear memory
  by one page. Red on the refused lever's state, green landed.
- `mem/string-cap-word-law` (TWICE-LAW kind): the re-entry checks plus a
  white-box walk of the free-list head table asserting no listed block's class
  size reaches into a later listed block — RED with the flag re-broken
  ("block listed at class 2 (32 B) reaches into block …"), green landed.

**Module sizes recorded while the refused attempt was built** (for the
record): the runtime additions cost ~1.2 KB of module bytes per program —
`fir` went 4695 → 5885 B (tools/lab.test.mjs records the sizes). Sharing the
class math as two cold-path runtime helpers brought every lab program's
module back down (fir to the landed 4953 B).

## REFUSED: empty-collection trims (array starter data, lazy map table) — no beneficiary

Measured shapes: 50k empty arrays cost 73 pages (48 B each: 32 obj class + 16
starter data), 50k empty maps cost 158 pages (160 B each: 32 obj + eager
128 B table). Deferring the array's starter data to first push (cap 0 → 4 on
first grow) and lazy-allocating the map's table on first insert would save
16 B/array and 128 B/map of footprint. Measured no-win for this repo: no bench
kernel, probe or example keeps large populations of never-filled collections
(the footprints above are synthetic). The trims also add a `cap == 0` branch
to three hot growth paths and two disposal paths. Refused as speculative;
revisit if a workload with many never-filled collections shows up — the
`live-arr-empty-50k` / `live-map-empty-50k` cases in the memscale harness
are the ready-made before/after probes.

## REFUSED: growth-law and grow-slack changes — law conflict, measured cost is the documented one

Doubling chains peak at ~2x live (arrays/bytes/strings) and ~3x live
(hash tables: chain + load-factor headroom), and the geometric grow policy
(`pages-short + size/2 + 1`) adds ~1.25–1.5x of page slack on top. Both are
documented laws; the slack is what makes repeated small allocations amortize
into few `memory.grow` calls. Changing either risks the wall-time law on every
kernel for a peak-pages win that free-list reuse already claws back on the
second pass (churn probes sit at +0 pages). Numbers above; refused.

## Known sharp edges (recorded, no lever)

1. **The byte-array starter buffer rides the bump-reservation invariant**:
   `rho_array_push` on a BYTE-slot array pushes the retired 4-byte starter
   buffer (cap 4 x 1 B) with `emitSizeClassIndex` clamping it into class 16.
   The block's TRUE capacity is 16 B only because the bump path reserves the
   full class size — the push now guards `cap >= 16` explicitly (like
   `rho_bytes_push` and the drop-walk bytes branches), but any future change
   that makes pop capacity smaller than class size would still turn this into
   an overwrite; the capacity law is what keeps it sound.
2. **The ASCII-flag/capacity-word coupling** — the root cause above. The
   `mem/string-cap-word-law` probe exists precisely so any future change to
   either side of that coupling is caught by the free-list walk.

## Artifacts and provenance

- Guards: `mem/reentry-reuse`, `mem/string-cap-word-law` in
  `tools/claimcheck.mjs`.
- Measurement harnesses and before/after JSONs:
  `lab/results/memsurvey-pow2.json`, `lab/results/memsurvey-fineband-refused.json` —
  the refused file is the refused intermediate state, kept as a record of the
  corruption's numbers, not a target.
- Provenance: the scratch tree this note cites — its harnesses, A/B drivers,
  repro fixtures and result records — is not part of the tracked tree; it is
  preserved in full on the branch `backup/lab-scratch-2026-12` (branched
  at `ec75d7b3`), and the numbers above stay reproducible from that branch.
