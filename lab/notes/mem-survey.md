# Memory survey — where rho's heap memory goes

Two measurement channels, both through
the real pipeline:

- **Byte-exact ABI microscope**
  (`backup/lab-scratch-2026-12:lab/scratch/memabi.mjs`): the rich boundary's
  `rho_abi_alloc(len, kind)` / `rho_abi_free(ptr)` run the module's own
  `rho_alloc` / `rho_raw_alloc` / `rho_drop` bodies, so consecutive returned
  pointers measure block strides, LIFO reuse and the no-split law with zero
  page quantization. Each section runs on a fresh instance (empty lists).
- **Page-delta channel**
  (`backup/lab-scratch-2026-12:lab/scratch/memsurvey.mjs` and
  `backup/lab-scratch-2026-12:lab/scratch/memscale.mjs`):
  `memory.buffer.byteLength` deltas are deterministic but quantized — the
  grow policy reserves `pages-short + current-size/2 + 1` pages, so peak pages
  read as ~1.25–1.5x the bump high-water (+1 page), and the initial memory is
  1 page, so churn under ~1 MB reads as +0 pages. Raw numbers:
  `lab/results/memsurvey-pow2.json` (the power-of-two allocator),
  `lab/results/memsurvey-fineband-refused.json`
  (the refused fine-band variant, see mem-levers.md).

## Layout facts (byte-exact, master)

| What | Measured how | Result | Verdict |
|---|---|---|---|
| Object header | ABI + source law | 8 B RC (strong@0, weak@4) + 4 B tag@8 = 12 B before payload | fine |
| String | stride scan len 0..130 | request `align8(20 + len)`; cap word carries the ASCII flag in bit 31 | fine |
| String class staircase | stride scan | master: 32/64/128/256 B blocks for len 0–12/13–44/45–108/109–129 | **lever** (up to ~49% rounding waste at each class top) |
| Array/Bytes object | source law + ABI | 24 B (len/cap/data at +12/+16/+20) → 32 B class on master | fine (exact under a fine band) |
| Array initial data | ABI | `raw_alloc(4 * stride)`, cap starts 4 | fine |
| Map/Set object | source law | 32 B exactly (len/cap/data/used/slotSize) → exact class | fine |
| Map/Set initial table | ABI + source law | eager `8 x 16 B = 128 B` (wide-value 8 x 24 B = 192 B) | **lever candidate** (lazy table would save 128 B per never-filled map; no repo workload benefits from it) |
| Struct / closure | source law | 12 B + fields (8-aligned); closure: vtable slot@12, captures after | fine |
| Alignment | ABI, 32 ptrs | every pointer 8-aligned | fine |
| Payload zeroing | ABI: pollute, free, realloc, read | payload zeroed before reuse on both bump and pop paths | fine |

## Free-list laws (byte-exact, `memabi.mjs` — all GREEN on master)

| Law | Measured how | Result | Verdict |
|---|---|---|---|
| LIFO exact-class reuse | free two classes, re-alloc both | popped addresses equal the freed addresses exactly | fine |
| No-split | free a 128-class block, request 64-class | bumps fresh; the 128 block still there for a 128 request | fine |
| Bytes disposal | free a Bytes pair, re-alloc | obj AND data block both recycled to the same addresses | fine |
| Sub-16B tail | three `Bytes.new()`-shaped 8 B data buffers | 8 B data blocks abandoned (never listed); 24/32 B objects recycled | fine |
| Wide-array understated push | source law | drop walk states cap*4 for 8-byte-slot arrays (≤ true capacity) | fine |

## Growth-law costs (page channel, master)

| Workload | Peak pages | Ideal | Overshoot | Verdict |
|---|---|---|---|---|
| Array[i32] push chain to 65536 | 12 | 8 | x1.50 (bump chain ~2x live + grow slack) | fine (documented doubling cost) |
| Array push to 65537 (just past a doubling boundary) | 23 | 8 | x2.87 | fine (worst-case boundary) |
| Bytes push chain 64k | 2 | 1 | x2.0 | fine (matches the pinned 13-vs-6 claim at 200k) |
| `Bytes.new(65536)` prealloc | 2 | 1 | x2.0 | fine |
| String `+=` chain to 32769 B | 6 | 0.5 | **x12** | **lever, in the tree**: the row above is the doubling law it measured — cap doubles to 65536, then the class rounds `align8(20 + 65536)` up to 131072 (pow2-class x cap-doubling gives a 2x block for every power-of-two-ish string). The grow-to-class law fills the class instead (one class per growth step; the fine band and 32 MiB+ keep doubling): re-measured through the real pipeline against the restored doubling law, the same chain drops 6 → 2 peak pages and its final block 131072 → 65536 B, the request's own class — `lab/results/strgrow.json` carries the A/B, the boundary sweep and the strjoin/fmt/JSON-encode no-regression legs |
| Map[i32,i32] grown to 10k | 12 | 4 | x3.00 (slot chain 512 KB bump for 256 KB live) | fine (doubling cost; hash tables are pow2-exact, no rounding waste) |
| Map[i32,i64] 10k | 23 | 6 | x3.83 | fine |
| Set[i32] 10k | 12 | 4 | x3.00 | fine |
| luma frame (bulk-fill path, 8.3 MB) | 129 | 126.56 | x1.02 | fine — the fill path's `cap = len` law is exact |
| churn-mixed-200k (400k alloc/free of two string sizes) | +0 | — | zero retention | fine — reuse is airtight; nothing fragments |
| soak-strings-200k | +0 | — | zero retention | fine |

## Footprints (page channel, master; page-rounded)

| Workload | Pages | Dominant cost | Verdict |
|---|---|---|---|
| 100k live 21-char strings | 158 | string blocks 100k x 64 B = 6.4 MB (62%) | **lever** |
| 100k live 46-char strings | 247 | 100k x 128 B = 12.8 MB (79%) | **lever** |
| 100k live 109-char strings | 544 | 100k x 256 B = 25.6 MB (72%) | **lever** |
| 50k empty arrays | 73 | 50k x (32 + 16) B | lever candidate (obj exact + data lazy under a fine band) |
| 50k empty maps | 158 | 50k x 160 B (obj 32 + eager table 128) | lever candidate (lazy table) |
| 50k live 3-field structs | 46 | 50k x 32 B (24 B request → 32 class) | **lever** |

## Per-element steady-state costs (from the measured laws)

- `Array[i32]`: 4 B/element + the doubling overshoot (cap-len average ~25% of
  the final cap; worst case 2x just past a boundary).
- `Array[byte]` / `Bytes`: 1 B/element, same doubling shape; `Bytes.new(n)`
  preallocates exactly (pinned by `bytes/new-cap-page-claim`).
- `Map[i32,i32]`: 21.3 B/entry at the 0.75 load factor steady state
  (16384 slots x 16 B / 10000 live), plus the retired-chain bump (~2x) visible
  only as peak, not footprint.
- Strings: `20 + cap` payload + class rounding — the only type that pays
  rounding on every allocation (the `+20` offset makes every 8-aligned size
  appear).

## Reserved region (source law, master)

1 page initial memory; free-list head table 28 x 4 B at 3712..3824; drop-stack
cells 3824..3836; trap record 3840..3864 (externally pinned — claimcheck reads
it); reserved 3864..3904; source name 3904..4096; string pool from 4096.
A 32-class head table would fill 3712..3840 exactly and needs the drop-stack
cells relocated into the reserved band (3864..3876) — that is the layout the
refused lever used; the map in ir.ts documents it.

## What this survey feeds

The one big, measured waste source is **class rounding on small objects**
(strings above all: 25–49% of every heap string's block on master). The lever
that attacks it, its measured wins, and why it is refused are in
`lab/notes/mem-levers.md`. The guard that keeps the eventual fix honest is the
`mem/reentry-reuse` claimcheck probe.

Provenance: the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and result records — is not part of the tracked tree; it is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`), and the numbers above stay reproducible from that branch.
