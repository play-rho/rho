# MEM lane — levers landed and refused (master a6581e6e, branch lane-mem;
# MEM2 outcome appended at the bottom: branch lane-mem2, master 83db5001)

## LEVER: fine-grained small size classes — REFUSED by lane-mem, LANDED by lane-mem2 (sound idea, real win; the reuse-law break had a root cause one lane down — see MEM2 outcome below)

**The idea.** Master's allocator has 28 power-of-two size classes (16 B .. 2 GiB).
Small heap objects — strings above all, whose request is `align8(20 + len)` and
therefore hits every 8-aligned size — pay up to ~49% rounding waste at each
class top (a 21-char string needs 41 B and gets a 64 B block). The lever:
two-bit-granularity classes below 256 B (8-byte steps 16..56, 16-byte steps
64..128, then 160/192/224), powers of two 256 B..32 MiB above — 32 classes,
head table 3712..3840 (drop-stack cells relocated into the reserved band at
3864..3872; trap record and pool untouched; ir.ts memory map updated).

**Measured wins** (before = master, after = lever; pages are peak, page-rounded
so the struct3 delta is partially swallowed by the grow-sawtooth — the ABI
microscope numbers below it are byte-exact):

| Case | Before | After | Delta |
|---|---|---|---|
| live-str21-100k (100k x 21-char strings) | 158 pages | 112 pages | −29% |
| live-str46-100k | 247 | 166 | −33% |
| live-str109-100k | 544 | 361 | −34% |
| live-arr-empty-50k (obj 24 exact vs 32) | 73 | 69 | −8 B/array |
| live-struct3-50k (24 B request hits the 24 class) | 46 | 50 | −8 B/struct (swallowed by page sawtooth) |
| live-map-empty-50k | 158 | 158 | ±0 (map obj + table already exact classes) |
| churn-mixed-200k / soak-strings-200k | 0 pages | 0 pages | ±0 (already flat) |
| sanity-kernel wall (200k mixed ops) | 9.7 ms | 10.0 ms | +3% — noise on a loaded machine |

Byte-exact staircase after the lever (`memabi.mjs`): strings of len
0–4/5–12/13–20/21–28/29–36/37–44/45–60/61–76/77–92/93–108/109–129 land in
24/32/40/48/56/64/80/96/112/128/160 B blocks — worst-case waste drops from
~49% to 18.75% for every request ≤ 256 B. All single-run reuse / no-split /
zeroing / alignment checks stayed green in every variant.

**Why REFUSED: it corrupts cross-run reuse.** The lever was fully implemented
and all in-run probes were green, but the std text suite fails with
`__rho_live_objects() == 1` after `main()` — intermittently at first, then
deterministically — and a minimal repro kills it:

```
node -e "
import('/private/tmp/rho-lane-mem/packages/compiler/dist/src/index.js').then(async (m) => {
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
(saved as the harness used in this lane: second `main()` traps inside
`__rho_drop_child` — the disposal walk follows a child pointer whose bytes are
a retired STRING's payload (`"195 "` = 0x20353931 read as a pointer). Run 1's
retired blocks sit on the fine-band free lists; run 2's pops hand a buffer to a
new owner while a live reference to the same region still exists — i.e. a
buffer was recycled while still live, or a push stated a size whose class did
not match its bump reservation. Master passes this double-run shape 6/6;
every lever variant corrupts it: with/without shared-helper calls for the
class math, 28 or 32 classes, either drop-cell placement.)

The exact push site whose stated size diverged from its block's true capacity
was NOT found within this lane's budget. Suspects, in order of likelihood:
one of the free-list push sites stating a size that no longer matches the
class its block was bump-reserved with (the capacity law — "every block's
capacity equals its class size" — must hold per class, and the fine band
changed which sizes share a class); or a string drop/realloc path reading the
capacity word's ASCII flag bit inconsistently with the fine band's tighter
classes. The repro is deterministic per module bytes (compiled output hashes
identical across processes), so a fixer can bisect it with the ABI microscope
(`lab/scratch/memabi.mjs`) plus a double-run loop.

**Guard landed.** `tools/claimcheck.mjs` gained the `mem/reentry-reuse` claim
(TWICE kind): `main()` runs twice on one instance; both runs must return the
same value, end leak-free, and NOT grow linear memory by one page. This is red
on the refused lever's state and green on master — the eventual fine-class fix
lands against it.

**Budget readings taken while the lever was built** (for the future fixer):
the runtime additions cost ~1.2 KB of module bytes per program — `fir` went
4695 → 5885 B against its 5869 B budget (baseline x 1.25, tools/lab.test.mjs).
Sharing the class math as two cold-path runtime helpers
(`__rho_class_index` for push sites, `__rho_class_size` for bump paths; hot
pop probes stay inlined) brought every lab budget back under. compiler.js
gzip moved 122.4 KB → 122.5 KB against the 123 KB cap in
packages/site/test/site.test.mjs — within cap, reported, not raised.

## MEM2 outcome (branch lane-mem2, master 83db5001) — the fine-band lever LANDED

**Root cause of the refused lever's cross-run corruption — not an allocator site at all.**
`rho_str_concat_n`'s ASCII-flag accumulator (`emitRhoStrConcatNBody`) was initialized to
1, digit pieces never touch it, and char pieces AND a bare 0/1 predicate — so every
all-scalar interpolation stored `total | 1` into the capacity word: an even byte total
claimed one capacity byte more than it allocated. Master's power-of-two classes swallowed
that silently: `align8(20 + len)` and `align8(21 + len)` always land in the same
power-of-two class, so the drop walk's size recovery (`align8(20 + cap)`) stated the
block's own class and the free lists never noticed. The fine band's 8-byte steps resolve
the difference: `align8(20 + 4) = 24` is the 24 B class, `align8(20 + 5) = 32` is the
32 B class — the 24 B string block was listed at 32, a later 32 B request popped it, and
the reuse zero range spilled 8 bytes into the next block. Run 1 zeroed a queued block's
RC header, so one block never reached a free list (`__rho_live_objects() == 1`); run 2
walked a chain whose link word was a retired string's payload — the `__rho_drop_child`
trap. Deterministic per module bytes because the corrupting pattern is. (Latent on
master: a master-class mismatch additionally needs `align8(20 + len)` to sit exactly on
a power-of-two boundary plus a matching later request — never fired in the suite.)

Evidence chain: push-site bisection first (abandoning the string object push alone made
every lever variant pass the double-run repro), then a temporary wasm-level
alloc/pop/push trace with a replay asserting the per-block laws — exactly one violation,
`push(ptr, stated 32)` for a block born at 24 B, the dying string reading `len 4,
cap 5` (the four-digit interpolation `"1300"`).

**The fix.** The accumulator holds the flag in bit 31 throughout: initialized to
`STR_ASCII_FLAG`, the char piece shifts its `cp < 0x80` predicate into bit 31 before the
AND; every other construction site already carried the flag form. `claimcheck` gained
`mem/string-cap-word-law` (TWICE-LAW kind): the `mem/reentry-reuse` checks plus a
white-box walk of the free-list head table asserting no listed block's class size
reaches into a later listed block — RED with the flag re-broken ("block listed at class
2 (32 B) reaches into block …"), GREEN landed.

**The lever.** 32 classes — 8-byte steps 16..56, 16-byte steps 64..128, then
160/192/224, powers of two 256 B..32 MiB above; head table 3712..3840, drop-stack cells
relocated into the reserved band at 3864..3876 (ir.ts memory map). ONE classification
law: the `emitSizeClassIndex` ladder inlined at the hot pop probes (`rho_alloc` /
`rho_raw_alloc`), shared as two cold runtime helpers — `__rho_class_size` for the bump
paths, `__rho_class_index` for every free-list push site — so a stated size and the
reservation it rode in with always land in the same class. Bug 1 from the list below is
also fixed: `rho_array_push`'s BYTE-slot realloc push now guards `cap >= 16` explicitly,
like `rho_bytes_push` and the drop walk's bytes branch.

**Final numbers** (pages, peak — load-independent; before = master 83db5001 re-measured,
after = lane-mem2; `lab/results/lane-mem2-after.json`; the refused lever's target
numbers are hit exactly):

| Case | Before | After | Delta |
|---|---|---|---|
| live-str21-100k (100k x 21-char strings) | 158 pages | 112 pages | −29% |
| live-str46-100k | 247 | 166 | −33% |
| live-str109-100k | 544 | 361 | −34% |
| live-arr-empty-50k (obj 24 exact vs 32) | 73 | 69 | −8 B/array |
| live-struct3-50k (24 B request hits the 24 class) | 46 | 50 | sawtooth-swallowed |
| live-map-empty-50k | 158 | 158 | ±0 (map obj + table already exact classes) |
| churn-mixed-200k / soak-strings-200k | 0 pages | 0 pages | ±0 (already flat) |

**Budgets:** fir wasm 4953 B against its 5869 B budget (baseline 4695 x 1.25; the two
shared helpers cost ~260 B of module bytes over master — the push sites shed their
inlined copies in exchange); mandel/luma/fnv within budgets; compiler.js 125.72 KB gzip
against the 126 KB pin in packages/site/test/site.test.mjs (baseline 125.52 KB — no cap
move). The body-count pins in emit-demand.test.ts / inline-access.test.ts moved +1/+2
for the two new helper bodies, comments updated. Byte-exact staircase verified through
`lab/scratch/memabi.mjs`: len 0–4/5–12/13–20/21–28/29–36/37–44/45–60/61–76/77–92/93–108/
109–129 land in 24/32/40/48/56/64/80/96/112/128/160 B blocks, and every reuse/no-split/
zeroing/alignment check stays green.

**State:** `pnpm build && pnpm test` green in every suite; `node tools/claimcheck.mjs`
all green (331 OK including the new probe); `node tools/fuzz.mjs` OK on the default
seeds; every std test passes the double-`main()` re-entry shape on one instance.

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
`live-arr-empty-50k` / `live-map-empty-50k` cases in `lab/scratch/memscale.mjs`
are the ready-made before/after probes.

## REFUSED: growth-law and grow-slack changes — law conflict, measured cost is the documented one

Doubling chains peak at ~2x live (arrays/bytes/strings) and ~3x live
(hash tables: chain + load-factor headroom), and the geometric grow policy
(`pages-short + size/2 + 1`) adds ~1.25–1.5x of page slack on top. Both are
documented laws; the slack is what makes repeated small allocations amortize
into few `memory.grow` calls. Changing either risks the wall-time law on every
kernel for a peak-pages win that free-list reuse already claws back on the
second pass (churn probes sit at +0 pages). Numbers above; not pursued.

## Bugs found (report-only)

1. **Master's byte-array starter buffers are pushed understated-unsafe at
   class 16** (pre-existing, not hit by the suite): `rho_array_push` on a
   BYTE-slot array pushes the retired 4-byte starter buffer (cap 4 x 1 B)
   with `emitSizeClassIndex` clamping it into class 16. The block's TRUE
   capacity is 16 B only because the bump path reserves the full class size —
   so it is correct today purely via the capacity law, but any future change
   that makes pop capacity smaller than class size turns this into an
   overwrite. The `rho_bytes_push` and drop-walk bytes branches guard
   `cap >= 16` explicitly; the array-push path relies on the bump-reservation
   invariant alone. Worth an explicit guard for symmetry.
2. **The refused lever's cross-run corruption** — documented above; repro and
   guard in place.

## State of the lane

- Landed: `mem/reentry-reuse` claimcheck probe; survey notes
  (mem-survey.md); measurement harnesses (`lab/scratch/memabi.mjs`,
  `memsurvey.mjs`, `memscale.mjs`) and before/after JSONs
  (`lab/results/lane-mem-before.json`, `lane-mem-after.json` — the "after" is
  the refused lever's state, kept as the fixer's target numbers).
- No compiler changes landed: `packages/compiler` is exactly master a6581e6e.

Provenance (2026-12-18, layout lane): the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and per-lane result records — was removed from the tracked tree (555 files, 39% of it compiled artifacts) and is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`); the numbers above stay reproducible from that branch.
