# Comments audit 153 — source comments and public module docs: dispositions

The audit's two instruments, run over `packages/compiler/src`, `packages/std/src`,
`packages/rho-libs/*/src`, `packages/lsp/src`, `packages/cli/src`:

1. **Block-size ranking.** A scanner ranked every contiguous `//` and `///`
   comment block by character count (12,183 blocks total; the 60 largest
   inspected by hand). The largest blocks are overwhelmingly genuine law
   blocks: the compiler's section headers state invariants (the interval
   analysis' derivation, the cycle registry's ABI, the escape analysis'
   classification), and the rho-libs/std `///` module headers are the caller
   contracts `rho doc` renders onto the site's API pages.
2. **Chronicle-marker grep.** Past-change narration (`used to`, `the old gate`,
   `the old lowering`, `historical law/behavior/name`, `SINCE 1.x`,
   `since hex 1.2.0`, `since 1.5`), measurement history (`MEASURED (2026-12-13,
   Node 24.1.0 ... Apple M4 Pro ...)`, `measured 160k`, `measured 3.7x`,
   `1.36x`, `+685 pages`, `69,496-local main`, `1,900 ten-local frames`,
   `531 bytes`, `552 bytes`, `~950`, `102 heap params across 115 units`,
   `0.4/1.9 KiB`, `5-14 ms`), survey/test narration (`the survey measured`,
   `the suite pins`, `the driver pins`, `a test pins`), and reviewer-flavored
   war stories (the quoted misresolution error in `checker/calls.ts`).

The register applied per hit is spec/style.md's: a comment states the invariant
or the non-obvious why beside the code; a `///` doc states the caller's
contract; shortening is a move, not an erasure — and in every row below the
displaced bytes are either measurement data whose home already exists
(`lab/results/*.json`) or narration the present-tense replacement states as the
rule that now holds. No normative sentence left a `///` page without its
contract remaining in place; the one law whose comment-level support was
trimmed (the stack-budget charge calibration) is already stated normatively in
`spec/reference/modules.md` ("plus a fixed overhead standing in for the
engine's own per-frame cost, so a frame-heavy recursion dies on rho's record
instead of the engine's raw stack overflow").

## The largest blocks (top of the size ranking)

| Block | Size | Disposition |
|---|---|---|
| `packages/compiler/src/bounds.ts:1408` (interval-based bounds-check elimination) | 153 lines | KEEP — the analysis' soundness derivation. Two chronicle phrases fixed ("historical law" x2, "the sketch recorded here for years" -> present-tense law). |
| `packages/compiler/src/wasm/emit/layout.ts:166` (the cycle registry) | 115 lines | KEEP — pure ABI/state-law block; no chronicle found. |
| `packages/compiler/src/rcborrow.ts:877` (read-only heap parameters) | 104 lines | KEEP the classification law; DELETE the hand-copied census numbers (102/115/89/24/18, "~2 RC calls") — the census lives at `lab/results/borrowparams-census.json`, which the comment already names. |
| `packages/compiler/src/wasm/emit/alloc.ts:56` (size-class free lists) | 59 lines | KEEP — allocator law; the "old buffer" hits are the data-structure sense (the buffer being replaced), not history. |
| `packages/compiler/src/wasm/emit/plan.ts:1201` (set/bytes value reposition) | 54 lines | KEEP — shape law; kernel names are shape examples, not run history. |
| `packages/rho-libs/binary/src/inflate/deflate.rho:97` (the compressor) | 55 lines | KEEP — codec law; one "measured 1.3x" clause fixed (row below). |
| `packages/compiler/src/canonical.ts:1` (canonical-flat boundary) | 50 lines | KEEP — ABI law; no chronicle found. |
| `packages/compiler/src/checker/comptime.ts:1` (comptime evaluation) | 44 lines | KEEP the budget law; DELETE the stack-snapshot measurement (515 host frames at rho depth 50) and the "once-nominal 256" narration; the boundary (one rho frame ~= ten host frames, a default stack dies ~230) stays. |
| `packages/compiler/src/checker/coverage.ts:418` (joint exhaustiveness) | 41 lines | KEEP — algorithm law; no chronicle found. |
| `packages/compiler/src/componentthunks.ts:1` (component lift/lower) | 42 lines | KEEP — ABI law; no chronicle found. |
| rho-libs `///` module headers (webgpu 271L, geom 208L, webcodecs 267L, image 189L, webgl 243L, design 180L, color 162L, pdf 182L, tex 164L, nn 144L, midi 161L, svg 139L, serial 164L, ...) | 90-271 lines each | KEEP — these are the rendered API pages (the module-doc contract shape: summary, surface, error members, laws). No history narration found in any; `inflate/mod.rho`'s MEASURED paragraph is the one deletion (row below). |
| `packages/std/src/*` `///` module headers (simd/raw, atomic, parallel, regex, iter, json, random, test, hash, wasm, unicode, ...) | 90-153 lines each | KEEP the contracts; fix the version/test narration hits (rows below). |

## Chronicle dispositions (each row one edit)

| File:line | Finding | Disposition | Where the content lives |
|---|---|---|---|
| `packages/compiler/src/pipeline.ts:3` | "the sequence `compileChecked` used to hand-unroll" | SHORTEN to present tense ("the sequence `compileChecked` spells") | self-contained |
| `packages/compiler/src/inline.ts:148` | product-bug war story: "the product bug this gate cures compiled a 69,496-local `main`" | DELETE the bug story; KEEP the engine ceiling (V8 refuses 50,001 with `local count too large`) — that is the boundary the gate encodes | ceiling stays in the comment |
| `packages/compiler/src/checker/comptime.ts:22` | "measured, not a nominal one" framing | SHORTEN to the cost model (one rho frame ~= ten host frames; a default stack dies ~220-230) | boundary already in `spec/reference/modules.md` ("the measured ceiling a default host stack carries with margin") |
| `packages/compiler/src/checker/comptime.ts:131` | stack-snapshot measurement (515 frames at depth 50 over a 25-frame baseline) + "The once-nominal 256 let `comptime count(230)` die" | DELETE the snapshot numbers and the past-default narration; keep 128's margin law | data deleted (snapshot); the boundary lives in the spec page above |
| `packages/compiler/src/checker/items.ts:386` | "the forgotten-import shape the survey measured as the highest-frequency low-cost repair" | DELETE the survey reference; keep the priority rationale in present tense | self-contained |
| `packages/compiler/src/checker/calls.ts:97-113` | the old gate's failure narrative, quoted misresolution error included | DELETE the war story; state the law that holds (the bare-variant index is one flat bare-name table, so the built-in constructors resolve by expected type and never consult it) | law stays in the comment |
| `packages/compiler/src/checker/indexing.ts:743` | "keeps the old permanent silence" | SHORTEN ("keeps the permanent silence") | self-contained |
| `packages/compiler/src/checker/items.ts:2197` | same phrase | SHORTEN | self-contained |
| `packages/compiler/src/checker/int-literals.ts:57` | "The old i32 window that accepted 0..4294967295 and wrapped ... is gone." | DELETE the sentence; the present law ("no wrap window") is the sentence before it | self-contained |
| `packages/compiler/src/checker/mono.ts:2138` | "the showcased benchmark programs return their i64 totals from main" | SHORTEN to the why ("a benchmarking total returns from main untruncated") | self-contained |
| `packages/compiler/src/bounds.ts:63,609,890,959,1416` | "historical law" x5 | SHORTEN to the law's present name (counting-loop law / exact form / header-length law) | self-contained |
| `packages/compiler/src/bounds.ts:1531` | "the sketch recorded here for years" | DELETE the chronicle clause; the sketch's content (the BOTH-comparisons argument) stays | self-contained |
| `packages/compiler/src/presize.ts:20` | "the lab fir kernel measured +685 pages against the ~256 ...; fnv +45 against ~17" | DELETE the measured numbers; keep the growth-chain high-water law (~2x the final buffer) | data deleted (the lab kernels exist; no normative content) |
| `packages/compiler/src/wasm/emit/gc.ts:311-330` | the dispose-mode comment duplicated verbatim; "the old GRAY re-push only queued duplicates ... and is gone" | DEDUPE to one copy; rephrase the GRAY clause as the present reason (a re-push would only queue duplicates) | self-contained |
| `packages/compiler/src/wasm/emit/plan.ts:876,1251` | "(measured 160k ...)" x2 | DELETE the numbers; keep the allocation-churn why | data deleted |
| `packages/compiler/src/wasm/emit/plan.ts:487` | "a miss used to allocate a fresh `[]` per lookup" | SHORTEN to the present hypothetical ("a fresh `[]` per miss would allocate on every scanned instruction") | self-contained |
| `packages/compiler/src/wasm/emit/strings.ts:285` | "(a growth chain's final block of 256 KiB for 64 KiB of bytes was observed)" | DELETE the observed-data parenthetical; keep the up-to-2x rounding law | data deleted |
| `packages/compiler/src/wasm/emit/strings.ts:977` | "the old lowering paid one allocation and one drop per appended character" | SHORTEN to the lever's present why (one allocation and one drop per appended scalar would otherwise precede the concat) | self-contained |
| `packages/compiler/src/wasm/emit/strbytes.ts:115` | "exactly what the old walk answered" | DELETE the clause | self-contained |
| `packages/compiler/src/wasm/emit/ops.ts:635` | "Measured on Node 24 / wasmtime 40, arm64." | DELETE the provenance line; keep the crossover why (V8's bulk builtins carry a fixed call cost) | data deleted |
| `packages/compiler/src/wasm/emit/hashtable.ts:370,416,455` | "the old per-slot probe/walk('s)" x3 | SHORTEN to present tense (the probe's/walk's own laws) | self-contained |
| `packages/compiler/src/wasm/emit/layout.ts:48-64` (`FRAME_FIXED_OVERHEAD_BYTES`) | hand-copied point measurements: "Node's wasm stack fits roughly 1,900 ten-local frames, about 531 bytes per frame" | DELETE the point measurements; keep the calibration law (the charge tracks V8's real frame and stays above wasmtime's leaner frames, so rho's record is the first failure) | law already normative in `spec/reference/modules.md` |
| `packages/compiler/src/wasm/emit/options.ts:165-172` (`stackBudget` doc) | same measurements: "1,900 ten-local frames (about 531 bytes each), a size this check counts at 552 bytes, so a 512 KiB budget holds ~950" | DELETE the point measurements; keep the mechanics (per-function frame bytes, trap kind 4, reset law) | `spec/reference/modules.md` owns the normative text |
| `packages/compiler/src/calibration.ts` (whole file) | dated, machine-anchored measurements (`2026-12-19`, `Apple M4 Pro`, `observed 2026-12-22`) | KEEP — this file is the calibration record itself; its date-and-machine provenance is the maintained contract AGENTS.md names, and the audit allowlists it explicitly | the file is the data home |
| `packages/std/src/hash.rho:55` | "which is the value the suite pins, and the JS reference in tools/std-tests-crypto.test.mjs computes both conditionings ... to prove" | SHORTEN to the contract (the module's ~0/~0 conditioning gives 0x62EC59E3F1A4F00A; the constant split is exactly the init/xorout) | contract stays in the doc |
| `packages/std/src/hash.rho:66-70` | "(one table ~+0.4 KiB of wasm, both ~+1.9 KiB, measured on the size pins' programs)" and "(~2k steps per table against 4,000,000)" | DELETE the measured sizes and the per-table step estimate; keep the DCE law and the budget law | data deleted; DCE/budget laws stay |
| `packages/std/src/hash.rho:108` | "the fixed-width spelling std/hex owns since hex 1.2.0" + "The hash driver pins the two spellings agreeing on the corner values." | SHORTEN: drop the version and the driver narration; state the contract (one line over std/hex's spelling; the two agree) | self-contained |
| `packages/std/src/json/scan.rho:35` | "the historical behavior" | SHORTEN ("one answer, so the error sites cannot tell the two apart") | self-contained |
| `packages/std/src/json/scan.rho:152` | "mirror the scanner's historical behavior exactly" | SHORTEN ("mirror the scanner's behavior exactly") | self-contained |
| `packages/std/src/json/scan.rho:284` | "what the historical decode walk checked" | SHORTEN ("what the decode walk checks") | self-contained |
| `packages/std/src/omap.rho:4-13` | "SINCE 1.2 ...", "SINCE 1.1 the surface carried ..." | REWRITE as the present contract (getOr, has, at with their laws); version narration deleted per style.md's doc-register rule | contract stays in the doc |
| `packages/std/src/iter/lazy.rho:162` | "and since 1.5 the producers ..." | SHORTEN (drop "since 1.5") | self-contained |
| `packages/std/src/future.rho:45` | "so a test pins each outcome exactly" | SHORTEN to the determinism contract alone | self-contained |
| `packages/std/src/bench.rho:23` | "the tests pin only the laws any run must satisfy" | REWORD as the contract ("the module guarantees only the laws any run must satisfy") + the example comment likewise | contract stays |
| `packages/std/src/securerandom.rho:33` | "(the suite pins the length, the range-free byte shape ...)" | REWORD as the guarantee itself | contract stays |
| `packages/std/src/props.rho:33` | "and the suite pins them there" | DELETE the clause; the range law is the sentence before it | self-contained |
| `packages/rho-libs/crypto/src/crypto.rho:19` | "the suite pins the published vectors ... with an independent JS reference ... recomputing every value" | REWORD as the interop contract (both hashes reproduce the published FIPS 180-4 vectors and RFC 4231's HMAC cases bit-exactly) | contract stays |
| `packages/rho-libs/binary/src/inflate/mod.rho:62-70` | the whole `MEASURED (2026-12-13, Node 24.1.0 / V8 on an Apple M4 Pro ...)` paragraph | DELETE — copied measurement data (per-fixture timings), not normative; the module's correctness contract (determinism, round trips, leak-free) is the paragraphs around it | data deleted |
| `packages/rho-libs/binary/src/inflate/mod.rho:141` | "the fold measured 3.7x slower decompression" | DELETE the number; keep the why (per-read call boundary and Result) and the `lab/results/inflate-bitreader.json` pointer | the data home is the named lab file |
| `packages/rho-libs/binary/src/inflate/deflate.rho:274` | "the fold onto the public put measured 1.3x slower compression" | DELETE the number; keep the why | same lab file |
| `packages/rho-libs/decimal/src/decimal.rho:810` | "the per-call rebuild the helper used to spell is gone" | DELETE the past-tense clause | self-contained |
| `packages/rho-libs/nn/src/nn/mod.rho:62-66` | "its own bias row measured slower as a window add", "measured on denseBackward's db shape, whose four-column walk lands only 1.1x" | DELETE the measured claims; keep the bit-exactness law and what stays scalar on purpose | contract stays; data deleted |
| `packages/rho-libs/nn/src/nn/backward.rho:210` | "(Measured: the win is small at 1.1x — ...)" | DELETE the measurement framing; keep the pace why and the scalar-tail note | self-contained |
| `packages/rho-libs/graphics/src/image/png/mod.rho:369-373` | "measured on one compiler, interleaved passes over 2000-byte rows, the view shape held ~1.36x ..." | DELETE the measurement; keep the why (the view folds the offset arithmetic and its bounds into three words) | data deleted |
| `packages/rho-libs/collections/src/bitset.rho:4` | "SINCE 1.1: `has` — ... the unit's historical `test`" | REWRITE as the present contract (one function under two names) | contract stays |
| `packages/rho-libs/collections/src/bitset.rho:180-184` | "this unit's historical name for the same question is `test`" | SHORTEN ("this unit's other name ...") | self-contained |
| `packages/rho-libs/ndarray/src/core.rho:31` | "exactly the per-type body the faces used to carry" | SHORTEN to present tense ("the per-type body the typed faces spell") | self-contained |
| `packages/rho-libs/ndarray/src/core.rho:622` | "the body it used to carry" | SHORTEN to present tense | self-contained |
| `packages/lsp/src/handlers.ts:3317` | "keeps the old behavior: every change is analyzed" | SHORTEN ("keeps the safe default: every change is analyzed") | self-contained |

## Explicit keeps (ordinary technical senses, allowlisted in the audit)

- "the old buffer/value/length/block" — the previous value in a
  copy-and-replace operation (`wasm/emit/alloc.ts`, `collections.ts`,
  `groups.ts`, `hashtable.ts`'s rehash, the atomic RMW "answers the OLD
  value" family in `checker/builtin-calls.ts`, `wasm/scan.ts`,
  `fe-access.ts`, `plan.ts:73`). Data-structure semantics, not history.
- "a hash table's member order is the table's history" (`checker/json.ts`,
  `checker/show.ts`, `checker/methods.ts:1510`) and the gc registry's
  "reuse history" (`wasm/emit/gc.ts`) — the insertion/reuse record sense.
- "measured from the emitted bytes" (`wasm/scan.ts`, `wasm/encoder.ts`,
  `wasm/emit/funcemitter.ts`, `wasm/emit/module.ts`, `emit.ts`) — the frame
  size is computed from the emitted body; measurement in the metrology sense.
- "narrows a regression to the pass that" (`pipeline-dev.ts`) and calibration's
  "a compile regression cannot slow a loop" — the debugging sense of
  regression.
- `packages/compiler/src/calibration.ts` — the calibration record's own
  provenance (dates, machine class, observed bands), maintained on every
  machine move per AGENTS.md; the audit exempts this one file.
- CLI `component.ts`'s "Homebrew locations (Apple silicon and Intel)" and
  `zip.ts`'s DOS epoch — architecture and wire-format facts.
- std `time.rho`/`clock.rho` dates — example output values.

## Spec/docs landing check

Every row above whose edit removed more than narration was checked against the
owning reference page: the stack-budget charge law and the comptime depth
ceiling are already stated in `spec/reference/modules.md`; the borrow-params
census and the inflate bit-reader fold live in the `lab/results/*.json` files
the comments name; the CRC size trade is a DCE-law restatement whose law stays
in the doc. No new normative page was needed; none of the deletions orphaned a
sentence the docs lack.
