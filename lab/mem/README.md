# Memory audit — where rho's wasm linear memory goes

Measurement-only documentation: the audit states the layout laws as built,
isolates per-shape heap costs with a probe set (structs, closures,
Option/Result nesting, module sizes), and keeps the continuity probes the
notes pin (`lab/notes/mem-levers.md`, `mem-survey.md`).

- **Machine**: darwin 25.2.0 arm64, Apple M4 Pro, Node v26.15.0. Wall ms are
  load-caveated (shared machine) and reported for sanity only; every byte,
  page and live column is exact and load-independent.
- **Method**: every number below comes from the real pipeline —
  `compileProject` -> `instantiateRho` in Node (`lab/mem/run.mjs`).
- **Reproducibility**: each saved run pair (`results/audit-run-1.json` /
  `audit-run-2.json`, `round2-run-1.json` / `round2-run-2.json`,
  `round3-run-1.json` / `round3-run-2.json`) is identical in every
  byte/page/live/ret column; only wall ms differ.

In the tables below, **R1** is the audit's first record and **R2** the
re-measurement taken after the levers it recommended landed (packed variant
tags, string grow-to-class cap rounding, const-at-use inlining, the
slice-receiver interval analysis, the unsigned-comparison family).

## Readout channel (what exists, what the harness uses)

The runtime exports exactly two memory readouts: the `memory` export and
`__rho_live_objects()` (the allocated-but-not-recycled block counter that
exit-time leak checks read — `packages/compiler/src/wasm/emit.ts:1075`). There
is no peak counter, and none is needed: wasm linear memory only grows, so
`memory.buffer.byteLength` read AFTER `main()` returns **is** the peak ever
reached. Initial memory is the same export read before `main()`. The harness
judges the probes by their exit status — every probe pins its own laws in
code and `main()` answers 0 when they held — and expects `live == 0` at exit
(the leak law); the workload examples ride along measured, not judged.

## Layout as built (ground truth, with sources)

Every heap object, without exception, carries:

| Offset | Word | Source |
|---|---|---|
| +0  | strong RC (u32; `1` at birth, saturating sentinel `IMMORTAL_RC = 0x7fffffff` for static pool objects) | `wasm/emit.ts:1337` (`emitRcHeaderTail`), `lower.ts:9889` |
| +4  | weak RC (u32; `0` at birth; `weak[T]` keeps a disposed block addressable) | `wasm/emit.ts:1075-1082` |
| +8  | type tag (`TYPE_TAG_OFFSET = 8`, `types.ts:510`); enums store the variant tag packed into this word's high half (payloads from +12) | `wasm/emit.ts:816-864`, `types.ts:760` |

Payload follows the header. Per-type laws:

| Type | Object (request = align8) | Payload layout | Source |
|---|---|---|---|
| String | `align8(20 + len)` — len@12, cap@16 (bit 31 = ASCII flag), bytes@20 | | `emit.ts:759-765`, `emit.ts:2025` |
| Array / Bytes | `24` — len@12, cap@16, data@20 (data is a separate `rho_raw_alloc` buffer; starter cap 4, `Type.new(n)` preallocates) | | `emit.ts:5025`, `emit.ts:5051` |
| Map / Set | `32` — len@12, cap@16, data@20, used@24, slotSize@28 | slots 16 B (24 B for i64/f64 values); eager 8-slot starter table (128 B, 192 B wide) | `emit.ts:816-864` |
| Struct | `align8(12 + fields)` — fields natural-aligned (i64/f64 8, else 4) from +12 | | `types.ts:701-731` |
| Enum | `align8(12 + payload)` with the variant tag packed at +8's high half (wide payloads keep +16) | | `types.ts:760-806` |
| Closure | `align8(16 + captures)` — funcref table slot@+12, captures from +16 | | `types.ts:814-838`, `emit.ts:256` |
| value struct | **no heap object at all** — fields ride consecutive wasm locals; refused as collection elements, enum payloads, closure captures, returns | | `types.ts:322-330`, `examples/value-structs.rho` |

Allocator: 32 size-class free lists (fine band 8-byte steps 16..56, 16-byte
steps 64..128, then 160/192/224; powers of two 256 B..32 MiB above; >= 32 MiB
skips the table and is abandoned at drop), head table at 3712..3840, one
classification law shared by three bodies (`emit.ts:1032-1229`). Bump path
reserves the FULL class size (capacity law); pops are exact-class LIFO with
payload zeroing. Growth: `delta = pages-short + memory.size/2 + 1`
(`emit.ts:1373-1432`) — the documented ~1.25-1.5x page slack. Initial memory =
`max(1, ceil(heapStart/65536))` pages (`emit.ts:9538-9552`); every program in
this audit starts at 1 page (heapStart ~ 4 KB + string pool).

## The probe set

`node lab/mem/run.mjs` — probes in `lab/mem/probes/*.rho`, one cost each.

| Probe | Isolates | Module B | Peak pages | Peak MiB | Live | Wall ms |
|---|---|---:|---:|---:|---:|---:|
| 00-baseline | floor: no heap traffic | 507 | 1 | 0.06 | 0 | 0.1 |
| 01-str21-100k | 100k live 21-char strings (48 B class) | 4286 | 113 | 7.06 | 0 | 5.9 |
| 02-str109-100k | 100k live 109-char strings (160 B class) | 4376 | 362 | 22.63 | 0 | 11.3 |
| 03-struct1-50k | 50k live 1-field heap structs (16 B class; header = 75% of the object) | 3638 | 29 | 1.81 | 0 | 1.7 |
| 04-struct3-50k | 50k live 3-field heap structs (24 B class, boxed per element) | 3785 | 51 | 3.19 | 0 | 2.7 |
| 05-struct8-50k | 50k live 8-field heap structs (48 B class; 4 B align pad) | 3834 | 74 | 4.63 | 0 | 3.7 |
| 06-bigarray-65536 | one Array[i32] at a doubling boundary | 3574 | 13 | 0.81 | 0 | 0.4 |
| 07-bigarray-65537 | one Array[i32], one element PAST the boundary | 3578 | 24 | 1.50 | 0 | 0.6 |
| 08-bytes-prealloc-64k | one Bytes.new(65536) + 65536 pushes (exact prealloc) | 3472 | 3 | 0.19 | 0 | 0.6 |
| 09-closure2-50k | 50k live closures over 2 i32 captures (24 B class each) | 4038 | 51 | 3.19 | 0 | 4.0 |
| 10-map-i32-10k | Map[i32,i32] at 10k entries (16 B slots, 0.75 load) | 5173 | 13 | 0.81 | 0 | 0.8 |
| 11-map-string-10k | Map[string,i32] at 10k distinct string keys | 5753 | 18 | 1.13 | 0 | 1.9 |
| 12-set-i32-10k | Set[i32] at 10k members | 4806 | 13 | 0.81 | 0 | 1.0 |
| 13-option1-100k | 100k live Option[i32] = Some (24 B wrapper at R1, 16 B after tag packing) | 3852 | 74 (R1) / 74 (R2) | 4.63 | 0 | 2.7 |
| 14-option3-100k | 100k live Option[Option[Option[i32]]] (3 wrappers + 2 pointer slots per scalar) | 4538 | 159 (R1) / 113 (R2) | 9.94 / 7.11 | 0 | 8.0 |
| 15-result1-100k | 100k live Result[i32,i32] = Ok (24 B wrapper at R1, 16 B after tag packing) | 3871 | 74 (R1) / 74 (R2) | 4.63 | 0 | 3.7 |
| 16-str-append-64k | one string `+=`-grown past 64 KiB (class-rounded cap law landed: 7 pages) | 3515 | 13 (R1) / 7 (R2) | 0.81 / 0.44 | 0 | 0.9 |
| 17-churn-mixed-200k | 400k mixed-size string builds, dropped immediately | 3720 | 1 | 0.06 | 0 | 12.3 |

All probes answered exit 0 — every in-code pin held — and ended leak-free
(live 0).

### Per-object accounting

`law B/obj` is the per-object heap cost the layout law predicts (header 12 +
payload, class-rounded; for arrays + the 4 B pointer slot). `measured B/obj`
divides the peak delta over baseline by the population; it reads ABOVE law
because the peak also carries (a) the keep-array's own doubling chain (~8
B/element: the final buffer plus the retired chain the bump pointer walked),
and (b) the grow policy's `+ size/2 + 1` reserve (~20-30% of the high-water at
these sizes). Decomposition example — 13-option1: objects 100k x 24 B = 36.6
pages + keep-array chain 12.2 pages = 48.8 pages high-water; +50% worst-case
reserve = 73 pages; measured 74 - 1 baseline = 73. The law column is the
object-cost signal; the measured column is the end-to-end confirmation.

| Probe | Count | Law B/obj | Measured B/obj |
|---|---:|---:|---:|
| 01-str21-100k | 100000 | 48 | 73.40 |
| 02-str109-100k | 100000 | 160 | 236.58 |
| 03-struct1-50k | 50000 | 16 | 36.70 |
| 04-struct3-50k | 50000 | 24 | 65.54 |
| 05-struct8-50k | 50000 | 48 | 95.68 |
| 06-bigarray-65536 | 65536 | 8 | 12.00 |
| 07-bigarray-65537 | 65537 | 8 | 23.00 |
| 08-bytes-prealloc-64k | 65536 | 1 | 2.00 |
| 09-closure2-50k | 50000 | 24 | 65.54 |
| 10-map-i32-10k | 10000 | 21 | 78.64 |
| 11-map-string-10k | 10000 | 47 | 111.41 |
| 12-set-i32-10k | 10000 | 21 | 78.64 |
| 13-option1-100k | 100000 | 24 (R1) / 16 (R2) | 47.84 |
| 14-option3-100k | 100000 | 76 (R1) / 52 (R2) | 103.55 |
| 15-result1-100k | 100000 | 24 (R1) / 16 (R2) | 47.84 |

Continuity with the prior notes: 01/02 are the fine-band lever's target
populations re-measured — 113/362 pages against the levers note's 112/361
"after" targets (+1 page each from the larger keep arrays; the fine-band wins
held). 06/07 reproduce the survey's 12 -> 23 doubling-cliff exactly. 17
confirms zero churn retention (+0 pages, leak-free).

## Real workloads (same readout)

| Example | Module B | Peak pages | Peak MiB | Live | Ret | Wall ms |
|---|---:|---:|---:|---:|---:|---:|
| word-frequency | 10741 | 1 | 0.06 | 0 | 1 | 0.4 |
| image-pipeline | 84607 | 7 | 0.44 | 0 | 384 | 7.3 |
| compress | 62285 | 7 | 0.44 | 0 | 460 | 7.4 |
| bigint | 17527 | 1 | 0.06 | 0 | 1 | 0.6 |

The headline for real programs: **they are small**. All four end
leak-free, all start at 1 page, and the largest heap peak is 7 pages (0.44
MiB). At this scale the dominant per-program memory cost is the MODULE BYTES
(10.7-84.6 KB of .wasm, std inclusion driven; helpers are already included on
demand), not the heap. The heap levers below are therefore prospective: they
pay on Option/struct/string-heavy populations, which the showcased
examples only exercise transiently. 17-churn and both 1-page workloads also
illustrate the page quantization: churn under ~1 MB reads as +0 pages.

## The per-object overhead truth

Every heap object pays three overhead terms on top of its payload: the
12 B header (strong + weak + tag; `emit.ts:1337`, `types.ts:508`), 8-byte
size alignment (`alignTo(cursor, 8)` in every `layout*` function), and the
allocator's class rounding (16 B minimum class; fine band 8-byte steps to 56,
16-byte steps to 128, 160/192/224; powers of two above — `emit.ts:1032`).
Running the built layout law over every probe shape:

| Shape | request | class | rounding waste | header share |
|---|---:|---:|---:|---:|
| struct 1 x i32 | 16 | 16 | 0 B | 75% |
| struct / S3 3 x i32 | 24 | 24 | 0 B | 50% |
| struct 8 x i32 | 48 (incl. 4 B align pad) | 48 | 0 B | 25% |
| P particle 4 x f64 | 48 | 48 | 0 B | 25% |
| `Option[heapT]` wrapper (packed tag) | 16 | 16 | 0 B | 75% |
| closure 2 x i32 caps | 24 | 24 | 0 B | 50% |
| string, 21 chars (`align8(20+21)`) | 48 | 48 | 0 B | 25% |
| string, 109 chars (`align8(20+109)`) | 136 | 160 | 24 B (15%) | — |
| Array / Bytes object | 24 | 24 | 0 B | 50% |
| Map / Set object (+128 B starter table) | 32 | 32 | 0 B | 37.5% |

Read: the fine band plus the probes' exact-class sizing leave the probe set
essentially waste-free — the cost that remains is the header itself and the
align8 padding. The only class-rounding waste in the probe set is str109's
24 B (15%) and probe 07's buffer cliff, which is cap doubling into the next
pow2 class plus the retired buffer at peak (the documented grow law, not
rounding). Above 256 B the single-shot waste bound returns: worst case 49.8%
(a 257..264 B request — a 237..244-char string — rides a 512 B block). No
probe, workload or bench holds a population there, and the pow2 steps are
landed law because doubling growth always rides class tops for free; adding
320/384/448 classes would re-run the fine-band lever with zero measured
beneficiaries — refused by the speculative-lever law.

A fresh full run of the harness reproduces both saved re-measurement records
(`results/round2-run-1.json`, `round2-run-2.json`) on the memory columns —
`initialPages`, `peakPages`, `live` — of all 25 programs. Only module bytes
move: all probes ±3 B of ABI drift, and word-frequency 10,404 -> 10,693 B
because the program adopted `std/iter`'s lazy view (a real program change,
not drift). The records' `ret` and `expect` columns speak for the harness of
their day: a probe's verdict now lives in its own code — main() answers 0
when every in-code pin held — not in a parsed header.

## The page staircase — a measured law

The first pass noted that 13/15's populations "sit on a grow-policy
staircase; the law column is the trustworthy signal". The direct proof: the
-33% per-object cut (tag packing) landed and the pages did not move — probes
13 and 15 hold 1.6 MB of live objects where they held 2.4 MB, and both still
peak at exactly 74 pages. Live populations map to discrete page steps
regardless of shape:

| live population (objects + slots) | step | shapes on it |
|---|---:|---|
| ~1.2 MB | 51p | 04, 09 |
| ~1.6-2.4 MB | 72-74p | 13/15 (R2, 1.6 MB) = 13/15 (R1, 2.4 MB) = 05 (2.4 MB) |
| ~4.8-5.0 MB | 105-113p | 20 (4.4 MB, 105p), 01/14 (4.8 MB, 113p) |
| 4 MiB single inline-stride buffer | 66p | 19 (the unboxed arena champion, 3.2 MB buffer + 1 MiB class waste) |
| push-built inline chain | 174p | 18 (the doubling chain's own step — chain bytes, not population bytes) |

Three different boxed shapes (48 B strings, 16 B wrappers, 48 B structs)
share the 113p step at the same population bytes; a 33% object-byte band
shares one 74p step; the unboxed landing moved the arena champion down to
its own 66p step and gave the push-built twin its own 174p step (the
chain's bytes, exactly the risk the landing scoped out). Consequence for
every future lever: quote law bytes for the per-object win, but size the
champion population so the predicted win crosses a step — otherwise the
landing will measure +0 pages and look like a regression. (The page-grow
law that makes the steps stays REFUSED; its slack is the documented
wall/pages trade.)

## What the landed levers bought

| Probe | R1 pages | R2 pages | R1 law B/obj | R2 law B/obj | Attribution |
|---|---:|---:|---:|---:|---|
| 13-option1-100k | 74 | 74 | 24 | 16 | tag packing: -33% per object, **+0 pages** (staircase, above) |
| 14-option3-100k | 159 | 113 | 76 | 52 | tag packing: **-29% pages**, -32% law (matches the landing's claim) |
| 15-result1-100k | 74 | 74 | 24 | 16 | tag packing: -33% per object, **+0 pages** (staircase) |
| 16-str-append-64k | 13 | 7 | — | — | cap rounding: **-46% pages** |
| 00-12, 17 | — | — | — | — | byte-identical pages; modules moved <= +-61 B (ABI/builtin drift) |
| word-frequency | 1 | 1 | — | — | module 10741 -> 10404 B (-3.1%) |
| image-pipeline | 7 | 7 | — | — | module 84607 -> 82623 B (-2.3%) |
| compress | 7 | 7 | — | — | module 62285 -> 60366 B (-3.1%) |
| bigint | 1 | 1 | — | — | module 17527 -> 17021 B (-2.9%) |

Read as a whole: the audit's first-pass recommendations paid exactly what the
audit predicted where the population is big enough to cross a page step
(14: -29% vs the -23% estimate; 16: -46%), and the workload modules shrunk
2.3-3.1% from const-at-use inlining plus the std usability work. The
headline still stands: real programs peak at 1-7 pages, so
module bytes (10.4-82.6 KB) remain the dominant per-program memory cost,
and every heap lever below is prospective.

## The champions: probes 18, 19, 20

- **18-particles-struct-100k** (174p on the inline face, live 0) — 100k
  live 4 x f64 structs in `Array[P]`, push-built, integrated one step
  through the in-place element write (`ps[k].x = ...` — deliberately
  representation-neutral: legal under boxing and inline alike; the old
  get/mutate/set dance is the lost-write refusal under inline elements,
  because a `get` boxes a fresh twin per read). This is the measured face
  of the scoped-out push-built class: the inline doubling chain moves full
  32 B elements (at 100k the chain walks ~8 MB of buffer copies vs the
  boxed era's 0.5 MB of pointer slots), so the push-built twin does not
  share the champion's win — 174p against the boxed era's 113p. The
  element-law column reads 32 B; the peak is the chain's, not the
  population's.
- **19-particles-prealloc-100k** (66p, live 0) — the champion: the same
  population in `Array.new(100000)` (the arena idiom), so no doubling
  chain shares the peak. The unboxed-element landing's gate numbers read
  here: 99p boxed → 66p inline, **-33% pages against the -25% gate**, the
  ~65-66p prediction paid exactly; the one 32 B-stride buffer fills the
  4 MiB class (the in-block waste is 1 MiB — class sizes are landed law).
- **20-option-struct-100k** (74p, live 0 — was 105p before the
  nullable-pointer landing) — 100k live `Option[S3]` = Some. The
  nullable-pointer repr deletes the wrapper (0 is None, the payload
  pointer is Some), so the element is the pointee alone: 24 B pointee +
  4 B slot = 28 B/element (law column 24 B, one object per element — the
  pre-niche law read 44 B across two objects). **-29.5% pages against
  the -25% gate**, two consecutive clean runs (74p/74p, live 0, ret 0;
  the record rides `lab/results/option-niche-gate.json`). The wrapper
  was 36% of the element's bytes — this lever is LANDED.

## Standing lever verdicts

Checked against the refused list first (`lab/notes/mem-levers.md`):
fine classes LANDED, empty-collection trims REFUSED, page-grow policy
REFUSED, header shrink REFUSED by arithmetic, interning REFUSED as
speculative — all re-affirmed by the measurements above, none re-litigated.

### Landed: packed variant tags (enum wrappers 24 -> 16 B)

Every `Option`/`Result`-style wrapper holds the 24 -> 16-byte law (wide
payloads keep +16), `mintTypeId` enforces the 16-bit budget with a loud
throw, the ABI moved to v3 with the slot offsets recorded, and an
adversarial audit (18 consumers, mixed-order payload layouts, 301-variant
enums, the type-id ceiling proven at both edges, weak retire/recycle at
scale) found no missed consumer. The audit's probes live in
`packages/compiler/test/enum-tag-pack-probes.test.ts` and
`mem/enum-tag-pack` / `mem/enum-tag-weak-retire` in claimcheck. Probe 14
measured -29% pages against this document's -23% estimate; probes 13/15's
100k populations sit on the grow-policy staircase (the per-object law column
is the trustworthy signal, not the page peak).

### Landed: string grow-to-class cap rounding

At string realloc, `newCap` fills the class the request lands in
(`newCap = classBytes(align8(20 + needed)) - 24`, ASCII-flag law
untouched; capacity stays unobservable from rho — `emit.ts:5045` makes that
an explicit law). Blocks become ~100% used at every growth step; the drop
walk's `20 + cap` size recovery then states the exact class size (the
capacity law holds even more tightly). Probe 16: 13 -> 7 pages (-46%).
Above the fine band's top (224 B) classes are powers of two, so a cap
landing just above a class boundary used to round `align8(20 + cap)` into a
block twice the size — every power-of-two-ish big string paid ~2x (x12
overshoot at 32 KiB on pre-fine-band classes; the shape persists above
224 B, hence this law). Its measured deltas ride the changelog and the
harness's law columns.

### Landed: unboxed struct-array elements

`Array[heapStructT]` holds one stride-wide inline buffer instead of a 4 B
pointer slot plus one class-rounded object per element. The waste it
deletes, per element: 1 x i32 field 20 B vs 4 inline (5.0x), 3 x i32 28
vs 12 (2.3x), 8 x i32 52 vs 32 (1.6x), the champion's 4 x f64 52 vs 32
(1.6x). The landing's gate read paid on its champion (probe 19): 99p
boxed → 66p inline, **-33% pages against the -25% gate**, the ~65-66p
prediction paid exactly (one 32 B-stride buffer, 3,200,000 B, riding the
4 MiB class; the in-block waste is 1 MiB and a class fix cannot shrink
it — size classes are landed law). Law bytes: -38%/element.

The scoped-out class is measured, not predicted: the push-built twin
(probe 18) reads 174p against the boxed era's 113p. Inline elements make
every array grow copy stride bytes instead of pointer bytes — at 100k the
doubling chain walks ~8 MB of buffer copies vs 0.5 MB of pointer slots —
so the unboxed win's claim stays scoped to arena/exact-size populations
(`Type.new(n)`, the documented constructor idiom). The probes' integration
step is the in-place element write (`ps[k].x = ...`), representation-neutral
by construction; the get/mutate/set dance on an inline array is the
lost-write refusal (a `get` boxes a fresh twin per read) and the checker
says so at E0218.

The non-pow2-straddle answer rides with the enabler below (the array
grow-to-class cap fill); the landing scoped its claim without it.

### Landed: nullable-pointer `Option[heapT]` (the niche repr)

The design note (`lab/notes/option-niche-design.md`) is the spec, landed
behind its own gate: probe 20 re-measured **105p -> 74p, -29.5% pages
against the -25% gate** (74p/74p on two consecutive clean runs, live 0,
ret 0 — the record names the commands and the differential's
classification: `lab/results/option-niche-gate.json`). The repr is a
semantic split at three IR-op emit cases, not a signature split: every
position keeps its word width and `isHeap` stays true, so the RC
machinery needs no correctness change and a None word costs zero RC
work. The stamp fires on the compiler-provided `Option[heapT]`
instantiations whose payload domain excludes 0 — `Option[i32]` was
already inline (nothing allocates), `Result` refuses structurally, user
generic enums never stamp, and the two refusals the landing added to the
note's own list: **`Option[weak[T]]` keeps the boxed wrapper** (the
disposal walk dispatches strong-vs-weak per slot type, and the boxed
form's second hop is what carried the payload's weak flag to the walk —
the niche would erase it), and **every instantiation a runtime
helper-built Option reaches declines** (the table lookups' `rho_map_get`
family, `rho_read_line`, the strict `rho_str_from_bytes` bake the boxed
shell — the declension's boundary walk covers them). The boundary
declension keeps every host-readable surface byte-identical: the
`rho_abi` option record, the `.d.ts` text and `RHO_ABI_MINOR` hold, and
an exported `Option[S3]` compiles with the boxed repr its record spells.
Law bytes: -36%/element (44 -> 28); module bytes move a few hundred
bytes down (the Some sites lose their `rho_alloc` calls). The
incremental reuse layer's fingerprint folds the toolchain version, so a
cross-version cache cannot serve stale boxed bytes. The adversarial
probe net lives in `packages/compiler/test/option-niche-probes.test.ts`
and `mem/opt-niche-struct-100k` / `mem/opt-niche-nested-somenone` in
claimcheck.

### Enabler: array-buffer grow-to-class cap fill (the string lever's law, generalized)

Array/Bytes buffers grow by cap doubling in the pow2 band. For pow2 strides
doubling never straddles a class boundary (stride x pow2 = pow2), but for
any non-pow2 stride — including the 12 B stride of the 3-field shape and
any struct-of-mixed-widths — each doubling can land just past a class
boundary and pay the next class (2x the block). The landed string law
(probe 16: 13 -> 7p) covers only the string realloc sites.

**Cost/lever.** One realloc law beside the landed one: `newCap =
classBytes(align8(stride * needed)) / stride`. No page win for pow2
strides (arithmetic no-op — probe 06/07's cliffs are the cap doubling
itself, not straddling); up to -50% of block bytes per growth for
non-pow2 strides. Its primary value is as the unboxed-struct-array
lever's enabler (the push-built regression note above).

**Risk / gate.** Low and guarded by pattern: the exact guards
(`mem/str-grow-to-class-64k` with its PAGECAP mode, `mem/reentry-reuse`)
are the templates; the capacity-unobservability law (`emit.ts:5045`)
covers arrays the way it covered strings. The unboxed struct-array lever
landed without it, scoped to arena populations; this enabler is the
standing answer for push-built non-pow2-stride populations (probe 18's
174p chain step) — rank it behind the nullable-pointer `Option` note
until a measured workload asks for it.

### Refused: header packing (12 -> 8 B) — the standing verdict

The candidate: strong + weak in one word (16+16 bits) at +0, tag at +4,
payload from +8. Recomputed against the built layout law including the
landed tag packing (the first arithmetic check covered struct shapes only;
strings, arrays and maps gain 8 B too):

| Shape | unpacked -> packed | class move |
|---|---|---|
| struct1 / struct3 / `Option` wrapper / closure 2-cap | ±0 B | unchanged (align8 + 16 B minimum swallow it) |
| struct8 / P particle / Array / Bytes / Map / Set / 0-21 char string | -8 B | 48->40, 24->16, 32->24, 48->40 |
| string ~109 chars | -32 B | 160 -> 128 |
| string ~244 chars | -8 B | 512 -> 256 |

So the win is real but narrow: -8 B on most small objects, -32 B only on
~100-char strings — and the staircase law says even a -33% per-object
cut measured +0 pages on the push-built probes (13/15), because page steps
hold ~1.5x-wide population bands. A -17% band cannot promise a step crossing
anywhere but the largest single-shape populations.

The unsoundness that decides it: **a 16-bit strong count cannot represent a
real program.** One dynamic string pushed into 100k array slots gives every
slot a strong reference — strong_rc = 100001 — compiled and run through
the real pipeline (ret 6, live 0, peak 24p). Any fixed split (16+16, or 24
strong + 8 weak) caps both counts; saturating either breaks the exit leak law
(`__rho_live_objects() > 0`); an overflow escape hatch adds a branch to every
`dup` and a second block shape to the disposal walk. Weak counts have the
same unbounded reach in principle (`weak[T]` collections). The coupling cost
sits on top: `emitRcHeaderTail`, `rho_dup` / `rho_drop` / `rho_weak_dup` /
`rho_weak_drop`, the disposal walk's weak-reachability snapshot (bit 0 of the
+4 word), the abiwrappers' header writes, the static pool's immortal headers
in the data segment (`lower.ts:695`, which mirrors the 12 B layout), and
every byte-offset law downstream (the drop walk's `align8(20 + cap)` size
recovery, the free-list push sites, the claimcheck white-box walk).

**Verdict, plainly: header packing is not worth the risk.** The
measured win is -8 B on shapes whose page peaks will not move (staircase),
the encoding is unsound without machinery that dwarfs the win, and the
earlier refusals were correct. (Also refused by arithmetic, same verdict:
the 8-alignment and the 16-byte minimum class eat most of a header shrink —
struct1 and struct3 do not move classes at all, struct8 48 -> 40 — while
weak counts need their word, the tag word is the disposal walk's
discriminator, and a packed header couples all three; `examples/weak.rho`
exercises the weak counts.) The levers worth taking remain the ones ranked
above: the nullable-pointer `Option` design note (basis 20, the ranked
lever still open) and the array cap-fill enabler for the measured
push-built chain class.

### Refused on the record

- **Empty-collection trims** (array starter data, lazy map table): 50k empty
  arrays cost 73 pages (48 B each: 32 obj class + 16 starter data), 50k empty
  maps cost 158 pages (160 B each: 32 obj + eager 128 B table). Deferring the
  array's starter data to first push (cap 0 -> 4 on first grow) and
  lazy-allocating the map's table on first insert would save 16 B/array and
  128 B/map of footprint. Measured no-win: no bench kernel, probe or example
  keeps large populations of never-filled collections (the footprints are
  synthetic). The trims also add a `cap == 0` branch to three hot growth
  paths and two disposal paths. Refused as speculative; revisit if a
  workload with many never-filled collections shows up — the
  `live-arr-empty-50k` / `live-map-empty-50k` cases in the memscale harness
  are the ready-made before/after probes. (Probes 10-12 confirm the starter
  is noise at real sizes: 16384-slot tables dominate.)
- **Page-grow policy / grow-slack changes**: doubling chains peak at ~2x live
  (arrays/bytes/strings) and ~3x live (hash tables: chain + load-factor
  headroom), and the geometric grow policy (`pages-short + size/2 + 1`) adds
  ~1.25-1.5x of page slack on top. Both are documented laws; the slack is
  what makes repeated small allocations amortize into few `memory.grow`
  calls, and it is the measured 20-30% gap in the accounting table. Changing
  either risks the wall-time law on every kernel for a peak-pages win that
  free-list reuse already claws back on the second pass (churn probes sit at
  +0 pages). Refused.
- **String interning**: literals already live in the immortal static pool
  (never counted, never freed — `emit.ts:767-772`); dynamic strings come
  from concat/readLine where duplicates are not demonstrably common in any
  repo workload (word-frequency's keys are distinct by construction). No
  measured population to intern; refused as speculative, per the repo's
  refusal law.
- **Scalar-enum unboxing** (probe 14's 52 B for one carried i32, 13x the
  payload) would need NaN-boxing or tag-word-over-payload reprs — a
  whole-ABI redesign no repo workload asks for. Not proposed; recorded so
  the next audit does not re-derive the refusal.
- **Module bytes**: no module-bytes lever is proposed — no measured waste
  shape exists in the data; the 2.3-3.1% workload shrink came from
  const-at-use inlining and std work, not from any memory lever.

## New-surface probes: views vs snapshots, region equality, sort layouts, lazy pipelines, sugar

Same readout and conventions as the probe set; pages and bytes exact and
load-independent, wall ms load-caveated (the box carried parallel load,
~3-5, during these runs). Two full runs, byte/page/live columns identical
(`results/round3-run-1.json`, `results/round3-run-2.json`); every probe
passed its checks and ended leak-free (live 0). Probes
`lab/mem/probes/21-*.rho` through `31-*.rho`; registered in `run.mjs`'s
`POPULATIONS` (the `lawBytes` comment block explains each per-object law).
The sort/iter/sugar probes import std, so the runner compiles probes with
the resolver+scopes on (inert for probes without imports).

| Probe | Isolates | Module B | Peak pages | Peak MiB | Live | Wall ms |
|---|---|---:|---:|---:|---:|---:|
| 21-fieldpath-view-rows-100k | 1000 per-iteration field-path views over 100k field slots | 4366 | 10 | 0.63 | 0 | 1.5 |
| 22-rows-owning-snapshot-100k | the owning twin: 1000 copied rows kept in Array[Array[i32]] | 4600 | 17 | 1.06 | 0 | 3.3 |
| 23-region-eq-view-100k | slice `==` over two 100k regions (worst case: differ at last) | 4831 | 23 | 1.44 | 0 | 1.1 |
| 24-region-eq-handloop-100k | the hand-rolled compare loop 23 replaces | 4080 | 23 | 1.44 | 0 | 0.8 |
| 25-bytes-sort-100k | 100k 8-byte Bytes keys, `a < b` ordering | 8800 | 163 | 10.19 | 0 | 59.3 |
| 26-string-sort-100k | the same keys as strings, `text.compare` | 9640 | 118 | 7.38 | 0 | 122 |
| 27-lazy-fma-100k | fused lazy filter+map+sum over 100k | 5794 | 10 | 0.63 | 0 | 3.3 |
| 28-handloop-fma-100k | the hand loop 27 must match page-for-page | 3652 | 10 | 0.63 | 0 | 1.3 |
| 29-lazy-take-dropmost-100k | lazy take(50) early exit over 100k, 1-in-1000 filter | 6221 | 10 | 0.63 | 0 | 2.1 |
| 30-sugar-pipeline-100k | eager filter+map+sum spelled through the dot | 4571 | 30 | 1.88 | 0 | 2.3 |
| 31-qualified-pipeline-100k | the qualified twin of 30's sugar spelling | 4575 | 30 | 1.88 | 0 | 2.5 |

### Verdicts, probe by probe

- **21 vs 22 (field-path views vs owning snapshots)**: the view idiom's peak
  is the owned data's own footprint (10p — the 100k-slot root array and its
  push chain, nothing else); 1000 fresh views per walk cost ZERO bytes. The
  owning twin pays 17p: 1000 rows x 540 B of row objects plus the root's
  own footprint at peak. Views save 7 pages (~41%) at this scale, and the
  per-iteration view churn is register-cheap by construction (three scalar
  words). No RC-emission lever: the view lowering already allocates nothing
  per iteration.
- **23 vs 24 (slice `==` vs the hand loop)**: identical peaks (23p — the two
  arrays, nothing added). The comparison spelling moves wall, not pages; at
  100k the builtin walk and the user loop both touch every element (worst
  case: differ at the last) and the walls sit within the load noise of each
  other. No leak, no lever.
- **25 vs 26 (Bytes ordering vs the string spelling)**: both leak-free with
  the sort's order pinned by the return. The per-key layout law is 44 B
  (24 B Bytes object + 8 B payload in the 16 B class + 4 B slot) vs 36 B
  (32 B string block + 4 B slot); the measured per-key reads 106 vs 77 B —
  the same law-to-measured amplification every push-built probe shows
  (keep-array doubling chain + the grow policy's page slack), not a new
  cost. Decomposition (phase markers via the fd_write callback): 25's peak
  is after-build 105p, after-sort 105p, end 163p — the growth lands at
  EXIT, not in the sort; 26's is after-build 73p, after-sort 118p, end
  118p — there the sort's own scratch crossed the boundary first and the
  exit stack rode the fresh slack (26 keys-only also ends 118p: the same
  +45 fires at exit instead, see the walk-stack fact below). The honest
  per-key layout delta is the law's 8 B/key (one extra 16 B class for the
  Bytes data buffer); inlining small Bytes payloads would be a
  representation/ABI lever, not an RC-emission one, and no probe here
  makes it a beneficiary at workload scale.
- **27 vs 28 (lazy iter vs the hand loop)**: identical peaks (10p) — the
  fused pipeline never materializes an element array; its few wrap structs
  and stage closures are sub-page. The std-iter-lazy note's claim holds
  page-for-page. The wall delta (3.3 vs 1.3 ms under load) is the
  first-class-fn indirect-call gap the std-iter-lazy note attributes; walls
  here are load-caveated and recorded for sanity only.
- **29 (lazy take early exit)**: 10p — the dropped 99.9% never
  materializes and the walk stops at the take bound. The eager collect/take
  twin's pages were never paid.
- **30 vs 31 (method sugar vs qualified calls)**: the sugar is a
  resolution-time rewrite — both spellings resolve to the same calls, so
  nothing lowers differently — and the pair law is behavioral equality,
  not byte equality: run.mjs's pair check pins same ret, same stdout,
  same pages, same live. Module bytes are not compared: they ride
  per-file source-position data and the embedded program name, so
  spelling-neutral edits (a comment line) move them with zero code
  change, and the few-byte difference in the records above is that
  riding data, not a lowering difference. Same pages (30p — the eager
  filter phase materializes a 50k-slot intermediate: 6 B of slots per
  input element law, 19 B measured with the usual chain+slack
  amplification), same ret. The pair is the tripwire against the sugar
  starting to lower differently, and it is quiet.
- **Measured fact (exit-time disposal-walk stack), from the 25/26
  decomposition**: dropping a 100k-element collection of refs pushes every
  dying child onto the disposal walk's stack — 4 B per entry, doubling
  bump reservations from 64 entries, region KEPT after the walk
  (`emit.ts`'s `emitRhoDropPushBody`, the documented never-`rho_alloc`
  law). At 100k dying children the stack needs ~400 KB; whether that moves
  pages is decided by whether the bump has the room in-page: str keys-only
  ended 73 -> 118p (+45: the crossing fired the grow policy's
  `short + size/2 + 1`, ~36+ pages of slack at that size), sort twin 105 ->
  163p (+58), while Bytes keys-only ended 105 -> 105p (+0: the same 400 KB
  rode the existing in-page slack, no grow fired). At real-workload scale
  (0-7 page peaks, collections far smaller) the stack stays sub-page and
  never fires — the four workload rows above are unchanged.

### The lever question

No RC-emission lever: every probe is leak-free, the view/`==`/lazy surfaces
allocate nothing per element, and the one candidate the decomposition
surfaced — disposing leaf-shaped children (strings, Bytes-with-raw-data)
inline in `__rho_drop_child` instead of queueing them on the walk stack,
capping the stack at nesting depth instead of element count — conflicts
with the recorded one-classification-law design (the inline path would
need a fourth copy of the size-class law) and pays only at 100k-element
collection exits whose bump lacks slack; the page cost when it does fire
is mostly the already-refused grow policy's slack, not the stack itself.
The measured verdict: the new surfaces are page-free where their laws
claim it, and the honest record is the table above plus the exit-stack
fact.

## Recommendation

The unboxed struct-array lever is landed and its gate read paid (probe
19: 99p → 66p, -33%); the biggest measured per-object waste still
standing is the **nullable-pointer `Option[heapT]`** (probe 20 unchanged
at 105p — the wrapper is 36% of the element's bytes): design note first,
the ABI split settled before any code, the landing judged by probe 20's
re-measurement. The push-built chain class (probe 18's 174p step) waits
for a measured workload; its enabler (the array cap-fill law) is ranked
beside it. The staircase law is the standing gift to every effort after
this: page steps, not page deltas, are what a heap landing must clear.

## Files

- `lab/mem/run.mjs` — the runner (compile + instantiate + readout + exit
  status/live judgment + per-object accounting; `--save`, `--only`;
  `POPULATIONS` rows for every probe).
- `lab/mem/probes/*.rho` — the probes, one cost each, their laws pinned in
  code (exit 0 when the pin holds; 00-17 the core set; 18/19/20 the
  champions; 21-31 the new surfaces).
- `lab/mem/results/audit-run-1.json`, `audit-run-2.json` — the first pass's
  two runs.
- `lab/mem/results/round2-run-1.json`, `round2-run-2.json` — the
  re-measurement's two runs.
- `lab/mem/results/round3-run-1.json`, `round3-run-2.json` — the
  new-surface probes' two runs.
- `lab/results/memfoot-face-retake-2026-12-31.json` — the unboxed-face
  retake (the champions' current numbers; names its runner and load
  window) and `lab/memfoot-poolscan.mjs` — the pruned string-pool tail
  scan (the refusal's record rides the retake).
- Reproduce: `pnpm build`, then `node lab/mem/run.mjs --save /tmp/r.json`.
