# Memory audit — where rho's wasm linear memory goes (lane-memaudit, 2026-12-19)

Measurement-only lane: no compiler files touched. This note re-baselines the
memory audit at master `bdf3d1bb` — the first audit since lane-mem2 landed the
fine-grained size classes (see `lab/notes/mem-levers.md`, `mem-survey.md`) —
with a fresh probe set (structs, closures, Option/Result nesting, module
sizes) alongside the continuity probes the earlier notes pinned.

- **Date / machine**: 2026-12-19, darwin 25.2.0 arm64, Apple M4 Pro, Node
  v26.15.0, compiler built from worktree `lane-memaudit` (master `bdf3d1bb`).
- **Method**: every number below comes from the real pipeline —
  `compileProject` -> `instantiateRho` in Node (`lab/mem/run.mjs`). Pages and
  bytes are exact and load-independent; wall ms are load-caveated (shared
  machine, 6 sibling lanes) and reported for sanity only.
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

Continuity with the prior notes: 01/02 are the lane-mem2 probes re-measured —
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
`mem/reentry-reuse` (both red-tested by lane-mem2's root cause, which was a
cap-word/flag mismatch).

**Surface.** `emit.ts` string concat/append realloc sites only (the array and
bytes doubling paths may share it later; their class waste is the same shape
but their workloads bulk-preallocate today).

### 4. Nullable-pointer repr for Option[heapT] (niche optimization) — needs its own design lane

`Option[String]`/`Option[Struct]` could be the bare pointer (None = 0):
eliminates the entire wrapper (24 B + the 4 B slot) where candidates 1 saves
8 B. But it splits the Option ABI by payload heapness (locals, params,
returns, struct fields, map values all need two shapes), interacts with RC
(None needs no drop — simpler; Some is the pointer itself), and cannot help
`Option[i32]` (0 is a valid payload) or `Result` (Err needs a carrier). The
biggest Option win available; also the biggest design. Not proposed for the
next lane — record it as the follow-on if Option-heavy workloads grow.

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
**candidate 3** in the same lane only if its budget allows — it is small,
guarded, and independent. Candidate 2 waits for a workload champion per the
repo's refusal law; candidate 4 gets a design note before any code.

## Files

- `lab/mem/run.mjs` — the runner (compile + instantiate + readout + expect
  checks + per-object accounting; `--save`, `--only`).
- `lab/mem/probes/*.rho` — 18 probes, one cost each, `// expect:` headers.
- `lab/mem/results/audit-run-1.json`, `audit-run-2.json` — the two runs.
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
  lane off the same plan; its measured deltas ride the changelog and the
  harness's law columns when it lands.
- Candidate 2 (unboxed struct-array elements) still waits for a workload
  champion; candidate 4 (nullable-pointer Option) still wants its design
  note first.
