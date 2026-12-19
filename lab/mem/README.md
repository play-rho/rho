# Memory audit — where rho's wasm linear memory goes (2026-12-19)

Measurement-only work: no compiler files touched. This note re-baselines the
memory audit at master `bdf3d1bb` — the first audit since the fine-grained
size classes landed (see `lab/notes/mem-levers.md`, `mem-survey.md`) —
with a fresh probe set (structs, closures, Option/Result nesting, module
sizes) alongside the continuity probes the earlier notes pinned.

- **Date / machine**: 2026-12-19, darwin 25.2.0 arm64, Apple M4 Pro, Node
  v26.15.0, compiler built at master `bdf3d1bb`.
- **Method**: every number below comes from the real pipeline —
  `compileProject` -> `instantiateRho` in Node (`lab/mem/run.mjs`). Pages and
  bytes are exact and load-independent; wall ms are load-caveated (shared
  machine) and reported for sanity only.
- **Reproducibility**: two full runs, byte/page/live columns identical
  (`results/audit-run-1.json`, `results/audit-run-2.json`; wall ms differ).

## Readout channel (what exists, what the harness uses)

The runtime exports exactly two memory readouts: the `memory` export and
`__rho_live_objects()` (the allocated-but-not-recycled block counter that
exit-time leak checks read — `packages/compiler/src/wasm/emit.ts:1075`). There
is no peak counter, and none is needed: wasm linear memory only grows, so
`memory.buffer.byteLength` read AFTER `main()` returns **is** the peak ever
reached. Initial memory is the same export read before `main()`. The harness
also verifies every program's `// expect:` value and expects `live == 0` at
exit (the leak law).

## Layout as built (ground truth, with sources)

Every heap object, without exception, carries:

| Offset | Word | Source |
|---|---|---|
| +0  | strong RC (u32; `1` at birth, saturating sentinel `IMMORTAL_RC = 0x7fffffff` for static pool objects) | `wasm/emit.ts:1337` (`emitRcHeaderTail`), `lower.ts:9889` |
| +4  | weak RC (u32; `0` at birth; `weak[T]` keeps a disposed block addressable) | `wasm/emit.ts:1075-1082` |
| +8  | type tag (`TYPE_TAG_OFFSET = 8`, `types.ts:510`); enums store the variant tag at +12 | `wasm/emit.ts:816-864`, `types.ts:760` |

Payload starts at +12. Per-type laws:

| Type | Object (request = align8) | Payload layout | Source |
|---|---|---|---|
| String | `align8(20 + len)` — len@12, cap@16 (bit 31 = ASCII flag), bytes@20 | | `emit.ts:759-765`, `emit.ts:2025` |
| Array / Bytes | `24` — len@12, cap@16, data@20 (data is a separate `rho_raw_alloc` buffer; starter cap 4, `Type.new(n)` preallocates) | | `emit.ts:5025`, `emit.ts:5051` |
| Map / Set | `32` — len@12, cap@16, data@20, used@24, slotSize@28 | slots 16 B (24 B for i64/f64 values); eager 8-slot starter table (128 B, 192 B wide) | `emit.ts:816-864` |
| Struct | `align8(12 + fields)` — fields natural-aligned (i64/f64 8, else 4) from +12 | | `types.ts:701-731` |
| Enum | `align8(maxPayloadEnd)` — variant tag@+12, payloads from +16 | | `types.ts:760-806` |
| Closure | `align8(16 + captures)` — funcref table slot@+12, captures from +16 | | `types.ts:814-838`, `emit.ts:256` |
| value struct | **no heap object at all** — fields ride consecutive wasm locals; refused as collection elements, enum payloads, closure captures, returns | | `types.ts:322-330`, `examples/65-value-structs.rho` |

Allocator: 32 size-class free lists (fine band 8-byte steps 16..56, 16-byte
steps 64..128, then 160/192/224; powers of two 256 B..32 MiB above; >= 32 MiB
skips the table and is abandoned at drop), head table at 3712..3840, one
classification law shared by three bodies (`emit.ts:1032-1229`). Bump path
reserves the FULL class size (capacity law); pops are exact-class LIFO with
payload zeroing. Growth: `delta = pages-short + memory.size/2 + 1`
(`emit.ts:1373-1432`) — the documented ~1.25-1.5x page slack. Initial memory =
`max(1, ceil(heapStart/65536))` pages (`emit.ts:9538-9552`); every program in
this audit starts at 1 page (heapStart ~ 4 KB + string pool).

## Probe results (run 1; run 2 identical in every byte/page/live column)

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
| 11-map-string-10k | Map[string,i32] at 10k distinct string keys | 5752 | 18 | 1.13 | 0 | 1.9 |
| 12-set-i32-10k | Set[i32] at 10k members | 4806 | 13 | 0.81 | 0 | 1.0 |
| 13-option1-100k | 100k live Option[i32] = Some (24 B wrapper each) | 3852 | 74 | 4.63 | 0 | 2.7 |
| 14-option3-100k | 100k live Option[Option[Option[i32]]] (3 wrappers = 72 B per scalar) | 4538 | 159 | 9.94 | 0 | 8.0 |
| 15-result1-100k | 100k live Result[i32,i32] = Ok (24 B wrapper each) | 3871 | 74 | 4.63 | 0 | 3.7 |
| 16-str-append-64k | one string `+=`-grown past 64 KiB (pow2 class x cap doubling) | 3515 | 13 | 0.81 | 0 | 0.9 |
| 17-churn-mixed-200k | 400k mixed-size string builds, dropped immediately | 3720 | 1 | 0.06 | 0 | 12.3 |

All probes returned their `// expect:` value and ended leak-free (live 0).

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
| 13-option1-100k | 100000 | 24 | 47.84 |
| 14-option3-100k | 100000 | 76 | 103.55 |
| 15-result1-100k | 100000 | 24 | 47.84 |

Continuity with the prior notes: 01/02 are the mem2 probes re-measured —
113/362 pages vs the notes' 112/361 "after" targets (+1 page each from the
larger keep arrays; the fine-band wins held). 06/07 reproduce the survey's
12->23 doubling-cliff exactly. 17 confirms zero churn retention (+0 pages,
leak-free).

## Real workloads (same readout)

| Example | Module B | Peak pages | Peak MiB | Live | Ret | Wall ms |
|---|---:|---:|---:|---:|---:|---:|
| 25-word-frequency | 10741 | 1 | 0.06 | 0 | 1 | 0.4 |
| 40-image-pipeline | 84607 | 7 | 0.44 | 0 | 384 | 7.3 |
| 48-compress | 62285 | 7 | 0.44 | 0 | 460 | 7.4 |
| 68-bigint | 17527 | 1 | 0.06 | 0 | 1 | 0.6 |

The audit's headline for real programs: **they are small**. All four end
leak-free, all start at 1 page, and the largest heap peak is 7 pages (0.44
MiB). At this scale the dominant per-program memory cost is the MODULE BYTES
(10.7-84.6 KB of .wasm, std inclusion driven; helpers are already included on
demand), not the heap. The heap levers below are therefore prospective: they
pay on Option/struct/string-heavy populations, which today's showcased
examples only exercise transiently. 17-churn and both 1-page workloads also
illustrate the page quantization: churn under ~1 MB reads as +0 pages.

## Ranked reduction candidates

Checked against the refused/landed list first (`lab/notes/mem-levers.md`):
fine size classes are LANDED (do not redo — 01/02 confirm the wins held);
empty-collection trims are REFUSED (no beneficiary workload; probes 10-12 show
tables dwarfing starters at real sizes); the page-grow policy is REFUSED
(law conflict; its slack is the measured 20-30% gap in the table above —
changing it trades every kernel's wall time for peak pages).

### 1. Enum wrapper shrink: pack the variant tag into the type-tag word (24 -> 16 B wrappers)

**The cost.** Every `Option`/`Result` value is a heap object: header 12 +
variant tag 4 (at +12) + payload from +16 = `align8(20 + payload)`. Even a
payload-free variant is 24 B (16 header+tag, 4 pad). An `Option[i32]` costs
24 B to carry 4 B; deep nesting multiplies (probe 14: 72 B + 12 B of pointer
slots to carry one i32). Result patterns in std (`std/json.rho`, `std/regex.rho`,
`std/checked.rho`) and `std/deque.rho`'s `Array[Option[T]]` ring (28 B/slot
for scalar T) pay this on every value.

**The lever.** Pack the variant tag into the type-tag word at +8
(`typeTag | variant << 16`; typeIds and variant tags are both far below
2^16). Enum payloads then start at +12, and the wrapper request becomes
`align8(12 + payload)` — 16 B for any scalar/pointer payload (exact 16-class
under the fine band), 24 B only for 8-byte-payload variants. Uniform across
all enums (unlike the nullable-pointer niche repr, see below), no ABI split.

**Estimated saving.** Wrappers 24 -> 16 B (-33%): probe 13 74 -> ~62 pages,
probe 14 159 -> ~123 pages (-23%), probe 15 74 -> ~62; `std/deque` slots 28 ->
20 B. Real-workload delta today ~0 (transient Options) — prospective value.

**Soundness risk.** Medium-low but wide: every site that stores or reads a
type tag must agree on the packing. The runtime reads tags in exactly one
place (the disposal walk's dispatch, `emit.ts:1746+`, incl. `emitBuiltinObjSize`)
plus pattern-match discrimination (lowered from `allocEnum`'s variantTag store,
`emit.ts:8168-8190`, and the enum field loads whose def offsets shift -4).
Structs/closures/strings keep plain tags; the walk's compares become masked.
16-bit typeIds cap programs at 65536 registered types (today's biggest
programs mint hundreds).

**Surface.** `types.ts` (`layoutEnumVariants`: payloadBase +16 -> +12),
`lower.ts` (pattern lowering, `?` operator, allocEnum instr), `emit.ts`
(allocEnum store, drop walk, enum field access), `ir.ts` docs. The prior notes
never proposed or refused this.

**Implementation plan.** (1) Change `layoutEnumVariants` so the variant tag
rides bits 16..31 of the +8 word and payloads start at +12; size law
`alignTo(12 + payloadEnd)`. (2) `lower.ts` allocEnum: store
`typeId | (variant << 16)`; pattern tests compare `(tag >> 16)`. (3) `emit.ts`:
the drop walk masks the tag word with 0xFFFF before dispatch; variant reads
shift. (4) Tests: examples 03/08/10/16/25, 68 (Option-heavy bigint),
std tests, claimcheck `mem/reentry-reuse` + `mem/string-cap-word-law` (the
cap-word law shares the "flags in tag words" theme), leak probes, fuzz seeds.

### 2. Unboxed struct arrays: lift the value-struct collection-element refusal

**The cost.** `Array[SomeStruct]` stores one POINTER per element (4 B slot)
plus a separate heap object per element (header 12 + fields, class-rounded).
Probe law: 1-field structs 20 B/element effective (4 ptr + 16 obj), 3-field
28 B, 8-field 52 B — vs 4/12/32 B inline. Boxing multiplies footprint
1.7-5x for scalar-field structs. The language already has the inline
representation (`value struct`, fields ride wasm locals) but REFUSES it as a
collection element (`examples/65-value-structs.rho` names the refusal list).

**The lever.** Allow `Array[valueStructT]` with multi-word slots: stride =
the value struct's byte size; no per-element RC or drop-walk changes at all
(value structs are heap-free by law — their members are scalars).

**Estimated saving.** Probe 03: 20 -> 4 B/element live (-80%), 29 -> ~9
pages; probe 04: 28 -> 12 (-57%), 51 -> ~26 pages; probe 05: 52 -> 32 (-38%).
**Champion gap (honest):** no current example or bench kernel holds a
struct-array population (kernels are scalar-array; `std/deque` is
Option-shaped). The repo's refusal precedent (`mem-levers.md`, "no
beneficiary") argues for landing this only with a workload that wants it, or
as the value-struct story's missing half when a kernel asks.

**Soundness risk.** Medium: the array slot law is 4/8 B today; element groups
flow through the value-struct member machinery (`types.ts:589-665`); push/pop
grow/copy paths need stride-aware moves; the drop walk must recycle the
buffer at `cap * stride` (a stride-carrying tag or tag word packing; note the
existing wide-array understated-push wart, `emit.ts:1844-1847`); bulkfill /
bulkcopy strides. No RC changes (the big simplification vs inline HEAP
structs, which should stay refused).

**Surface.** checker (element eligibility law), `lower.ts` (array instrs
group-aware), `emit.ts` (array helpers' strides, drop walk, fill/copy),
`types.ts` layout. Bigger than candidate 1; do it behind a workload.

### 3. Grow-to-class cap rounding for >= 256 B strings (pow2-class x cap-doubling waste)

**The cost.** Above the fine band's top (224 B), classes are powers of two.
String `+=` doubles cap, and a cap landing just above a class boundary rounds
`align8(20 + cap)` into a block twice the size — every power-of-two-ish big
string pays ~2x. Probe 16 (one string grown past 64 KiB): 13 pages peak for a
~64 KiB payload (ideal 1 page); the final block alone is 256 KiB for 64 KiB
of bytes. The survey measured x12 overshoot at 32 KiB on pre-fine-band
master; the shape persists above 224 B.

**The lever.** At string realloc, set `newCap` to FILL the class the request
lands in (`newCap = classBytes(align8(20 + needed)) - 24`, ASCII-flag law
untouched; capacity stays unobservable from rho — `emit.ts:5045` makes that
an explicit law). Blocks become ~100% used at every growth step; the drop
walk's `20 + cap` size recovery then states the exact class size (the
capacity law holds even more tightly than today).

**Estimated saving.** Up to -50% of block bytes for big grown strings;
probe 16's final block 256 -> 128 KiB (-2 pages here). Real-workload delta
today ~0 (no big-string workload among the four; luma bulk-fills with
`cap = len`, exact). **Not the refused lever:** the refused note covers the
PAGE grow policy (`memory.grow` slack), not the per-object cap law.

**Soundness risk.** Low and well-guarded: one realloc law, and the exact
guards for it already exist — claimcheck `mem/string-cap-word-law` and
`mem/reentry-reuse` (both red-tested by the mem2 root cause, which was a
cap-word/flag mismatch).

**Surface.** `emit.ts` string concat/append realloc sites only (the array and
bytes doubling paths may share it later; their class waste is the same shape
but their workloads bulk-preallocate today).

### 4. Nullable-pointer repr for Option[heapT] (niche optimization) — needs its own design round

`Option[String]`/`Option[Struct]` could be the bare pointer (None = 0):
eliminates the entire wrapper (24 B + the 4 B slot) where candidates 1 saves
8 B. But it splits the Option ABI by payload heapness (locals, params,
returns, struct fields, map values all need two shapes), interacts with RC
(None needs no drop — simpler; Some is the pointer itself), and cannot help
`Option[i32]` (0 is a valid payload) or `Result` (Err needs a carrier). The
biggest Option win available; also the biggest design. Not proposed for the
next round — record it as the follow-on if Option-heavy workloads grow.

### Rejected by arithmetic (newly checked, not in prior notes)

- **Header shrink (12 -> 8 B).** The 8-alignment and the 16-byte minimum
  class eat it: struct1 16 -> align8(8+4) = 16 (no change); struct3 24 ->
  24 (no change); struct8 48 -> 40 (-8); only 8+-field structs and
  8-byte-payload wrappers gain, and only 4-8 B. Against that: weak counts
  need their word (`weak[T]` is a real feature, probe 05-weak exists), the
  tag word is the disposal walk's discriminator, and a packed header couples
  all three (`examples/05-weak.rho` exercises the weak counts). Cost >>
  benefit; refused.
- **String interning.** Literals already live in the immortal static pool
  (never counted, never freed — `emit.ts:767-772`); dynamic strings come from
  concat/readLine where duplicates are not demonstrably common in any repo
  workload (word-frequency's keys are distinct by construction). No measured
  population to intern; refused as speculative, per the repo's refusal law.
- **Map/Set starter-table trims** — already REFUSED in `mem-levers.md`;
  probes 10-12 confirm the starter is noise at real sizes (16384-slot tables
  dominate).

## Recommendation

Land **candidate 1 (packed variant tags)** next: uniform, mechanical, the
biggest per-object win available without a new workload (33% off every
Option/Result value; 23% off probe 14's peak), contained to three files plus
tests, with the existing claimcheck memory guards standing watch. Carry
**candidate 3** in the same round only if its budget allows — it is small,
guarded, and independent. Candidate 2 waits for a workload champion per the
repo's refusal law; candidate 4 gets a design note before any code.

## Files

- `lab/mem/run.mjs` — the runner (compile + instantiate + readout + expect
  checks + per-object accounting; `--save`, `--only`).
- `lab/mem/probes/*.rho` — the probes, one cost each, `// expect:` headers
  (18 in round one; 21 since round two).
- `lab/mem/results/audit-run-1.json`, `audit-run-2.json` — round one's runs.
- `lab/mem/results/round2-run-1.json`, `round2-run-2.json` — round two's runs.
- Reproduce: `pnpm build`, then `node lab/mem/run.mjs --save /tmp/r.json`.

## Outcome (2026-12-19, post-audit)

- **Candidate 1 (packed variant tags) landed** the same day: every
  Option/Result-style wrapper holds the 24→16-byte law (wide payloads keep
  +16), `mintTypeId` enforces the 16-bit budget with a loud throw, the ABI
  moved to v3 with the slot offsets recorded, and an adversarial audit
  (18 consumers, mixed-order payload layouts, 301-variant enums, the
  type-id ceiling proven at both edges, weak retire/recycle at scale) found
  no missed consumer. The audit's probes live in
  `packages/compiler/test/enum-tag-pack-probes.test.ts` and
  `mem/enum-tag-pack` / `mem/enum-tag-weak-retire` in claimcheck. Probe 14
  measured −29% pages against this document's −23% estimate; probe 13/15's
  100k populations sit on a grow-policy staircase (the per-object law column
  is the trustworthy signal, not the page peak).
- **Candidate 3 (grow-to-class cap rounding) is implemented** in a follow-up
  off the same plan; its measured deltas ride the changelog and the
  harness's law columns.
- Candidate 2 (unboxed struct-array elements) still waits for a workload
  champion; candidate 4 (nullable-pointer Option) still wants its design
  note first.

# Round two — re-measurement after the landings (2026-12-19, master `13efe59f`)

Same harness, same probes, same conventions, run against today's master —
since round one (built at `bdf3d1bb`) the enum tag packing (candidate 1),
the string grow-to-class cap rounding (candidate 3), const-at-use inlining,
the slice-receiver interval analysis and the unsigned-comparison family all
landed. Three probes join (18/19/20, the champions below); probe 16's
header comment was corrected to state the landed cap law (its pages moved
13 -> 7 in the capround landing; the comment still described the straddle).

- **Date / machine**: 2026-12-19, darwin 25.2.0 arm64, Apple M4 Pro, Node
  v26.15.0, compiler built at master `13efe59f`. Walls taken under parallel
  build load (load averages 10-22 on 12 cores) — caveated as always; every
  byte/page/live column is exact and load-independent.
- **Reproducibility**: two full runs, byte/page/live/ret columns identical
  (`results/round2-run-1.json`, `results/round2-run-2.json`).
- **Correctness drift vs round one**: none. Every probe's `ret`, `expect`
  and `live == 0` matches the committed round-one record exactly; the four
  workloads' returns are unchanged (1/384/460/1).

## Delta table — what the landed work bought

| Probe | R1 pages | R2 pages | R1 law B/obj | R2 law B/obj | Attribution |
|---|---:|---:|---:|---:|---|
| 13-option1-100k | 74 | 74 | 24 | 16 | tag packing: -33% per object, **+0 pages** (staircase, below) |
| 14-option3-100k | 159 | 113 | 76 | 52 | tag packing: **-29% pages**, -32% law (matches the landing's claim) |
| 15-result1-100k | 74 | 74 | 24 | 16 | tag packing: -33% per object, **+0 pages** (staircase) |
| 16-str-append-64k | 13 | 7 | — | — | cap rounding: **-46% pages** |
| 00-12, 17 | — | — | — | — | byte-identical pages; modules moved <= +-61 B (ABI/builtin drift) |
| 25-word-frequency | 1 | 1 | — | — | module 10741 -> 10404 B (-3.1%) |
| 40-image-pipeline | 7 | 7 | — | — | module 84607 -> 82623 B (-2.3%) |
| 48-compress | 7 | 7 | — | — | module 62285 -> 60366 B (-3.1%) |
| 68-bigint | 1 | 1 | — | — | module 17527 -> 17021 B (-2.9%) |

Read as a whole: the two round-one recommendations paid exactly what the
audit predicted where the population is big enough to cross a page step
(14: -29% vs the -23% estimate; 16: -46%), and the workload modules shrunk
2.3-3.1% from const-at-use inlining plus the std usability rounds. The
headline of round one still stands: real programs peak at 1-7 pages, so
module bytes (10.4-82.6 KB) remain the dominant per-program memory cost,
and every heap lever below is prospective.

## The page staircase — new measured law (round two's reason to exist)

Round one's Outcome said 13/15's populations "sit on a grow-policy
staircase; the law column is the trustworthy signal". Round two now has
direct proof, because the -33% object-byte cut LANDED and the pages did
not move: probes 13 and 15 hold 1.6 MB of live objects where they held
2.4 MB, and both still peak at exactly 74 pages. From today's table, live
populations map to discrete page steps regardless of shape:

| live population (objects + slots) | step | shapes on it |
|---|---:|---|
| ~1.2 MB | 51p | 04, 09 |
| ~1.6-2.4 MB | 72-74p | 13/15 (R2, 1.6 MB) = 13/15 (R1, 2.4 MB) = 05 (2.4 MB) |
| ~4.8-5.0 MB | 99-113p | 19 (4.96 MB prealloc, 99p), 20 (4.4 MB, 105p), 01/14/18 (4.8 MB, 113p) |

Three different shapes (48 B strings, 16 B wrappers, 48 B structs) share
the 113p step at the same population bytes; a 33% object-byte band shares
one 74p step. Consequence for every future lever: quote law bytes for the
per-object win, but size the champion population so the predicted win
crosses a step — otherwise the landing will measure +0 pages and look
like a regression. (The page-grow law that makes the steps stays REFUSED;
its slack is the documented wall/pages trade.)

## New probes (round two)

- **18-particles-struct-100k** (113p, live 0) — the workload champion for
  candidate 2: 100k live 4 x f64 structs in `Array[P]`, push-built, then
  integrated one step through get/mutate/set. The shape is deliberately
  representation-neutral (get/mutate/set is legal under boxing and inline
  alike). Today's cost: 4 B slot + 48 B object = 52 B/element effective;
  law column 48 B/obj, measured 73.40 B/obj (chain + reserve on top).
- **19-particles-prealloc-100k** (99p, live 0) — the champion's controlled
  twin: the same population in `Array.new(100000)` (the arena idiom), so
  no keep-array doubling chain shares the peak; measured 64.23 B/obj. This
  is the page number the lever champions against: 99p today.
- **20-option-struct-100k** (105p, live 0) — the measured basis round one
  lacked for candidate 4: 100k live `Option[S3]` = Some. Effective cost
  44 B/element (16 B wrapper + 24 B pointee + 4 B slot; law column 40 B
  for the two objects); measured 68.16 B/obj. The wrapper is 36% of the
  element's bytes.

## Ranked levers for the next implementation round

Checked against the refused list first (`lab/notes/mem-levers.md`):
fine classes LANDED, empty-collection trims REFUSED, page-grow policy
REFUSED, header shrink REFUSED by arithmetic, interning REFUSED as
speculative — all re-affirmed by this round's numbers, none re-litigated.

### 1. Unboxed struct-array elements (round-one candidate 2 — the champion now exists)

**The shape it targets.** `Array[heapStructT]`: one 4 B pointer slot plus
one class-rounded object per element. Round one's probes quantify the
waste per element: 1 x i32 field 20 B vs 4 inline (5.0x), 3 x i32 28 vs 12
(2.3x), 8 x i32 52 vs 32 (1.6x); the champion's 4 x f64: 52 vs 32 (1.6x).

**Measured cost and estimated win (the gate numbers).** Probe 19 measures
99p for 100k boxed particles; the inline law replaces slot+object with one
32 B-stride buffer — 3,200,000 B, which the pow2 class band rounds into a
4 MiB block: predicted peak ~65-66p, **-33% pages** (the in-block waste is
1 MiB; a class fix cannot shrink it, size classes are landed law). Law
bytes: -38%/element. On the push-built twin (18, 113p) the win is NOT
predicted: the inline doubling chain moves full elements (at 100k the
chain walks ~8 MB of buffer copies vs 0.5 MB of pointer slots today) and
can erase or reverse the page win — see the risk below.

**Risk / gate.**
- *Push-built regression*: unboxed elements make every array grow copy
  stride bytes instead of pointer bytes. The lever's claim must be scoped
  to arena/exact-size populations (19's idiom — `Type.new(n)` is a real,
  documented constructor) unless the landing also adds the array
  grow-to-class cap fill (below); even then the chain's byte volume is
  stride-proportional — a wall-time cost the perf lanes must sign off.
- *Straddle arithmetic*: for pow2 strides, cap doubling and class filling
  coincide (stride x pow2-cap is always pow2-aligned — no straddle, the
  string lever's law is a no-op there). Non-pow2 strides (the 3 x i32
  struct = stride 12) DO straddle: cap 65537 x 12 B = 786,444 B lands in
  the 1 MiB class under fill, but doubling asks 1,572,864 B -> the 2 MiB
  class — 2x the block. Bundle the array cap-fill law for non-pow2
  strides, or scope the claim to pow2 strides.
- *Soundness*: stride-aware push/pop/grow/copy/bulkfill; the drop walk
  recycles the buffer at `cap * stride`; NO RC changes (scalar-member
  value structs are heap-free by law — the eligibility refusal list in
  `examples/65-value-structs.rho` stays).
- *Gate (satisfied this round)*: round one refused this lever "without a
  workload champion"; probes 18/19 are that champion, with the measured
  99p / predicted ~65p as the numbers the landing re-measures. Do not
  land if the re-measured 19 shows less than -25% pages.

### 2. Nullable-pointer `Option[heapT]` (round-one candidate 4 — the measured basis now exists)

**The shape it targets.** `Option[String]`, `Option[SomeStruct]`: today a
16 B wrapper object (packed tag, pointer payload) rides on top of the
pointee. Probe 20 measures the wrapper at 16 of the element's 44 B
(36%). The niche repr (None = 0, Some = the bare pointer) deletes the
wrapper: 44 -> 28 B/element, **-36% law bytes**; predicted pages on 20
~-25-30% (2.8 MB population vs 4.4 MB), to be re-measured at landing.

**Risk / gate.** Unchanged from round one: the ABI splits by payload
heapness (locals, params, returns, struct fields, map values all need two
shapes); `None` needs no drop (simpler), `Some` IS the pointer; cannot
help `Option[i32]` (0 is a valid payload) or `Result` (Err needs a
carrier). The gate stands: design note first, then land behind probe 20's
re-measurement. Candidate 1's packed tags and this lever compose (the
niche only fires when the payload is heap — the tag word's variant half
stays for scalar-payload enums).

### 3. Array-buffer grow-to-class cap fill (new this round — the string lever's law, generalized)

**The shape it targets.** Array/Bytes buffers grow by cap doubling in the
pow2 band. For pow2 strides doubling never straddles a class boundary
(stride x pow2 = pow2), but for any non-pow2 stride — including the 12 B
stride of candidate 2's 3-field shape and any struct-of-mixed-widths —
each doubling can land just past a class boundary and pay the next class
(2x the block). The string law landed in the capround lane (probe 16:
13 -> 7p) covers only the string realloc sites.

**Cost/lever.** One realloc law beside the landed one: `newCap =
classBytes(align8(stride * needed)) / stride`. No page win for pow2
strides (arithmetic no-op — probe 06/07's cliffs are the cap doubling
itself, not straddling); up to -50% of block bytes per growth for
non-pow2 strides. Its primary value is as candidate 1's enabler (the
push-built regression note above).

**Risk / gate.** Low and guarded by pattern: the exact guards
(`mem/str-grow-to-class-64k` with its PAGECAP mode, `mem/reentry-reuse`)
are the templates; the capacity-unobservability law (`emit.ts:5045`)
covers arrays the way it covered strings. Land only in the same round as
candidate 1 (or behind a measured non-pow2-stride workload if landed
alone).

### Record-only findings (no lever)

- **The staircase law** (above): a landed -33% per-object cut moved pages
  by exactly zero at a 100k population; page peaks quantize into steps
  that hold 1.5x-wide population bands. Every future mem lane: law bytes
  are the per-object signal, page steps are the landing gate.
- **Module bytes** (10.4-82.6 KB) remain the real-workload dominant; the
  2.3-3.1% shrink this round came from const-at-use inlining and std
  rounds, not from any memory lever. No module-bytes lever is proposed:
  no measured waste shape exists in this round's data.
- **Scalar-enum unboxing** (the 14-probe's 52 B for one carried i32, 13x
  the payload) would need NaN-boxing or tag-word-over-payload reprs — a
  whole-ABI redesign no repo workload asks for. Not proposed; recorded so
  the next audit does not re-derive the refusal.

## Recommendation

Land **candidate 2 (unboxed struct-array elements)** next — it is the
biggest measured per-object waste remaining (up to 5x on scalar-field
structs), its workload champion now exists and is measured (19: 99p
today, ~65p predicted), and its two hard edges (push-built chain volume,
non-pow2-stride straddle) have concrete, small answers: scope the claim
to arena-built populations and bundle the array cap-fill law. Carry
**candidate 4's design note** in the same round (probe 20 is its measured
basis; the note must settle the ABI split before any code). The staircase
law is round two's standing gift to every lane after: page steps, not
page deltas, are what a heap landing must clear.

## Round-two files

- `lab/mem/probes/18-particles-struct-100k.rho`, `19-particles-prealloc-100k.rho`,
  `20-option-struct-100k.rho` — the champion pair and candidate 4's basis.
- `lab/mem/probes/16-str-append-64k.rho` — header comment corrected to
  the landed cap law (measurement untouched: 7p both runs, matching the
  capround landing's claim).
- `lab/mem/results/round2-run-1.json`, `round2-run-2.json` — the two runs
  at master `13efe59f` (byte/page/live/ret identical between them).
- `lab/mem/run.mjs` — `POPULATIONS` rows for the three new probes.
- Reproduce: `pnpm build && node lab/mem/run.mjs --save /tmp/r2.json`.

# Round 2.5 — salvage check, the per-object overhead truth, and the header-packing verdict (2026-12-19, master `32da250b`)

The memopt lane picked up round two's uncommitted tree, re-ran the harness,
and took the one remaining candidate lever (header packing) to a numbers
verdict. No compiler change landed: `packages/compiler` is exactly master
`32da250b` (one commit past round two's base — the iterunlock merge, which
touches only `examples/` and `spec/`).

## The round-two record re-verified

A fresh full run (`node lab/mem/run.mjs`) at `32da250b` matches both saved
round-two records — `results/round2-run-1.json` and `round2-run-2.json` — on
every `initialPages`, `peakPages`, `live`, `ret` and `expect` column of all
25 programs. Only module bytes moved: all probes ±3 B of ABI drift, and
25-word-frequency 10,404 -> 10,693 B because iterunlock rewrote it onto
`std/iter` (a real program change, not drift). The round-two JSONs stand as
saved; the round-two analysis above needs no correction.

## The per-object overhead truth (computed from the layout law, probed)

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
| `Option[heapT]` wrapper | 16 | 16 | 0 B | 75% |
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
320/384/448 classes would re-run the mem2 fine-band lever with zero measured
beneficiaries — refused by the speculative-lever law.

## Header packing — re-checked post-tag-packing, refused again (this round's verdict)

The candidate: strong + weak in one word (16+16 bits) at +0, tag at +4,
payload from +8 — a 12 -> 8 B header. Recomputed with today's built layout
law (the round-one check predated the enum tag packing):

| Shape | today -> packed | class move |
|---|---|---|
| struct1 / struct3 / `Option` wrapper / closure 2-cap | ±0 B | unchanged (align8 + 16 B minimum swallow it) |
| struct8 / P particle / Array / Bytes / Map / Set / 0-21 char string | -8 B | 48->40, 24->16, 32->24, 48->40 |
| string ~109 chars | -32 B | 160 -> 128 |
| string ~244 chars | -8 B | 512 -> 256 |

So the win is real but narrow: -8 B on most small objects, -32 B only on
~100-char strings — and round two's staircase law says even a -33% per-object
cut measured +0 pages on the push-built probes (13/15), because page steps
hold ~1.5x-wide population bands. A -17% band cannot promise a step crossing
anywhere but the largest single-shape populations. (This recheck also widens
round one's arithmetic, which covered struct shapes only: strings, arrays and
maps gain 8 B too. The refusal stands on stronger grounds than "the win is
zero".)

The unsoundness that decides it: **a 16-bit strong count cannot represent a
real program.** One dynamic string pushed into 100k array slots gives every
slot a strong reference — strong_rc = 100001 — compiled and run through
today's pipeline (ret 6, live 0, peak 24p). Any fixed split (16+16, or 24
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

**Verdict, plainly: header packing is not worth the risk this round.** The
measured win is -8 B on shapes whose page peaks will not move (staircase),
the encoding is unsound without machinery that dwarfs the win, and two prior
rounds' refusals were correct. The levers worth a lane remain the ones round
two already ranked: unboxed struct-array elements (candidate 2, champion
19 at 99p) and the nullable-pointer `Option` design note (candidate 4,
basis 20).

## What this round landed

This section — the measurement documentation. Before/after bytes per object
is identity (no compiler change): the table above is the record. Gates run
green on the untouched tree: compiler fast suite, `tools/claimcheck.mjs`
(581/0), full `pnpm test` — counts recorded in the round's report.

## Round three — the new-surface probes (field-path views, region ==, ordering, lazy iter, sugar)

- **Date / machine / method**: 2026-12-19, darwin arm64 Apple M4 Pro, Node
  v26.15.0, compiler built at master `e89a684b`. Same readout as the audit:
  pages and bytes exact and load-independent; wall ms load-caveated (the box
  carried parallel lanes, load ~3-5 during these runs). Two full runs,
  byte/page/live columns identical (`results/round3-run-1.json`,
  `results/round3-run-2.json`); every probe returned its `// expect:` value
  and ended leak-free (live 0).
- **Probes**: `lab/mem/probes/21-*.rho` through `31-*.rho`; registered in
  `run.mjs`'s `POPULATIONS` (the `lawBytes` comment block explains each
  per-object law). The sort/iter/sugar probes import std, so the runner now
  compiles probes with the resolver+scopes on (inert for probes without
  imports).

| Probe | Isolates | Module B | Peak pages | Peak MiB | Live | Wall ms |
|---|---|---:|---:|---:|---:|---:|
| 21-fieldpath-view-rows-100k | 1000 per-iteration field-path views over 100k field slots | 4366 | 10 | 0.63 | 0 | 1.5 |
| 22-rows-owning-snapshot-100k | the owning twin: 1000 copied rows kept in Array[Array[i32]] | 4600 | 17 | 1.06 | 0 | 3.3 |
| 23-region-eq-view-100k | slice `==` over two 100k regions (worst case: differ at last) | 4831 | 23 | 1.44 | 0 | 1.1 |
| 24-region-eq-handloop-100k | the hand-rolled compare loop 23 replaces | 4080 | 23 | 1.44 | 0 | 0.8 |
| 25-bytes-sort-100k | 100k 8-byte Bytes keys, `a < b` ordering | 8800 | 163 | 10.19 | 0 | 59.3 |
| 26-string-sort-100k | the same keys as strings, `text::compare` | 9640 | 118 | 7.38 | 0 | 122 |
| 27-lazy-fma-100k | fused lazy filter+map+sum over 100k | 5794 | 10 | 0.63 | 0 | 3.3 |
| 28-handloop-fma-100k | the hand loop 27 must match page-for-page | 3652 | 10 | 0.63 | 0 | 1.3 |
| 29-lazy-take-dropmost-100k | lazy take(50) early exit over 100k, 1-in-1000 filter | 6221 | 10 | 0.63 | 0 | 2.1 |
| 30-sugar-pipeline-100k | eager filter+map+sum spelled through the dot | 4571 | 30 | 1.88 | 0 | 2.3 |
| 31-qualified-pipeline-100k | the qualified spelling 30 must compile to | 4575 | 30 | 1.88 | 0 | 2.5 |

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
  and stage closures are sub-page. The std-iter-lazy landing's claim holds
  page-for-page. The wall delta (3.3 vs 1.3 ms under load) is the
  first-class-fn indirect-call gap the std-iter-lazy note attributes; walls
  here are load-caveated and recorded for sanity only.
- **29 (lazy take early exit)**: 10p — the dropped 99.9% never
  materializes and the walk stops at the take bound. The eager collect/take
  twin's pages were never paid.
- **30 vs 31 (method sugar vs qualified calls)**: the audit's first
  byte-identity pair. Compiled under a COMMON label the two spellings
  produce byte-identical modules (4506 B each, verified directly); the 4 B
  module difference in the records above is exactly the label-length
  difference riding the embedded program name. Same pages (30p — the eager
  filter phase materializes a 50k-slot intermediate: 6 B of slots per
  input element law, 19 B measured with the usual chain+slack
  amplification), same ret. The sugar rewrite lowers identically; the pair
  is the tripwire against divergence, and it is quiet.
- **New measured fact (exit-time disposal-walk stack), from the 25/26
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

### The round-three lever question

No RC-emission lever: every probe is leak-free, the view/`==`/lazy surfaces
allocate nothing per element, and the one candidate the decomposition
surfaced — disposing leaf-shaped children (strings, Bytes-with-raw-data)
inline in `__rho_drop_child` instead of queueing them on the walk stack,
capping the stack at nesting depth instead of element count — conflicts
with the recorded one-classification-law design (the inline path would
need a fourth copy of the size-class law) and pays only at 100k-element
collection exits whose bump lacks slack; the page cost when it does fire
is mostly the already-refused grow policy's slack, not the stack itself.
Measured verdict stands: the new surfaces are page-free where their laws
claim it, and the honest record is the table above plus the exit-stack
fact.

