# Optimization-space survey

The standing follow-up category's survey: memory footprint, algorithmic
complexity, language-feature use, and startup/compile latency — surveyed for
what the prior art leaves OPEN, not what it settled. Read-only for source
code; the deliverables are this note and one page-delta probe
(`lab/optsurvey-wide-drop.mjs` → `lab/results/wide-drop-strand.json`, ledger
row added), and nothing else.

Method and constraints: ~9 lanes ran concurrently, so NO new wall-clock
numbers were taken. Everything quantitative is either read from existing
records (each named) or measured through the deterministic page-delta
channel (load-independent, the mem-survey's channel). Complexity verdicts
are by inspection over the already-acquitted shapes; the 2026-12-23
complexity survey (`lab/results/complexity-survey-2026-12-23.json`) proved
the big passes' growth curves with ratio-only stress pairs, and this survey
did not re-open its acquittals.

Resolution status of the ranked table (updated as each row settles): #2 is
banked — the per-arm tables share copy-on-write, verified corpus-wide with
the interleaved record at `lab/results/constprop-cow-corpus.json` (the
row's cost figures above are stale). #3 is banked — the plain-run cache
routing rides `rhoCachedProjectCompile` with the key's mode law, verified
with the gap pins and the measurement at `lab/results/run-cache.json`.
#4 is banked — the file-level dirty short-circuit landed and was audited
with the rename pin and the quiet-load re-take at `lab/results/incrdirty.json`
(the row's 2.7x verify-cost premise is retired: the fingerprint phase is
~15% of the rebuild wall and the phase itself drops ~40x). #5 is banked —
the Pike VM's Scratch rides on the Regex, measured at
`lab/results/regex-scratch.json`. #6 is banked — the link prune assembles
through the growable `ByteWriter`, with the heap record at
`lab/results/link-writer.json`. #7 is banked — the core type registry
intern probes by its own hash (`lab/results/registry-hash.json`, hygiene
class as ranked). #1 is banked — the width-distinct drop tag landed and the
component boundary's reintroduction plus the missing cap field were cured
beside it (`lab/results/wide-drop-cure.json`); the boundary-lift buffer
recycling defect the audit surfaced is tracked on its own.

Prior art cross-checked before ranking: `lab/notes/mem-survey.md`,
`mem-levers.md`, `escape-analysis.md`, `escape.md`, `stdalg-census.md`,
`receiver-length-tracking.md`, `strhash-map.md`, `std-iter-lazy.md`,
`loop-unswitching.md`, `tierbudget.md`, `engines.md`, `arena.md`,
`complexity-survey-2026-12-23.json`, and the tree's recent levers (the
devirtualization locals ceiling, the simd widening, the handle glue, the
link door maps, the lsp degradation work).

## Ranked findings (win/risk order)

| # | Site | Cost today | Fix | Win class | Risk |
|---|---|---|---|---|---|
| 1 | Drop walk understates wide-array buffers (`wasm/emit/drop.ts`, the `ARRAY_TYPE_TAG` branch ~231-237; the law comment `wasm/emit/alloc.ts:91-95`) | **Measured leak-shaped**: 818 pages (~53.6 MB) grown by 20k create+fill+drop cycles of one 256-slot `Array[f64]`, vs 0 pages for the `Array[i32]` twin (`lab/results/wide-drop-strand.json`) | A width-distinct tag (e.g. `ARRAY_WIDE_TYPE_TAG`) so the drop walk states `cap*8` | Footprint/correctness — wide-array churn grows memory linearly today | Medium-low: tag-space change touches the drop walk + claimcheck; the `mem/string-cap-word-law` pattern is the exact guard recipe |
| 2 | constprop's per-arm table clones (`constprop.ts:1299-1330`, `BLOCKING_TABLE_CAP` at 166) | Now the top compile phase: 1753 ms of ~4843 ms phase totals across the compspeed corpus (36%), and 1425 ms of gen/match-20000's 2798 ms wall (51%) — `lab/results/compspeed-after.json` | Read-only arms share the parent table (copy-on-write / mark-on-write), keeping the killed-at-join merge law | Compile latency on match-heavy and generated code | Medium: the `if`/`match` merge law ("an arm KILLED joins as killed") must survive a shared-table rewrite; the pass's bit-exactness pins guard it |
| 3 | `rho run` compiles fresh every invocation (project mode `cli.ts:6228`, file mode `cli.ts:6303`) while `.rho-cache/` exists and serves the build paths (`cache.ts`; used at `cli.ts:5717`, `5860`) | Every run pays the whole compile — the imported std closure comes out of the 2.36 MB std tree (166 files, measured byte counts), and compspeed's walls put even showcase programs at hundreds of ms per compile under load | Route plain runs (non-reporting, non-coverage, non-instrumented — the bypass laws at `cli.ts:5706-5709` for builds and `cli.ts:6200-6206` for the run's own allocation-log shape) through `rhoCachedProjectCompile` with mode in the key (already captured) | CLI startup, and every spawn-heavy test leg (`rho test`/std tests spawn the CLI per case) | Low: the cache's hit law is byte-identical by construction and pinned; reporting and instrumented runs keep their always-compile law |
| 4 | Incremental rebuild re-fingerprints every function every rebuild (`incremental.ts` header: "Before reuse, each function's lowering inputs are hashed") | At the recorded 22,002-function project: incremental 21,795.7 ms vs fullRecompile 8,032.5 ms — the verify pass costs ~2.7x a full recompile that skips fingerprinting (`lab/results/incremental-scaling.json`: lowered 3, reused 21,999) | A file-level dirty short-circuit: a file whose content hash matches the record AND whose callees' fingerprint hashes all match replays its functions without re-walking ASTs (mix stored hashes only) | Watch-mode rebuild latency at scale | Medium: staleness is the layer's named worst bug; the chain rule (caller fingerprints name callee fingerprints) must still see cross-file moves |
| 5 | `std/regex` builds a fresh `Scratch` per public call (`mod.rho:238,247,264,371`; `newScratch` at `vm.rho:20-55`) | Every `isMatch`/`find`/`findAll` allocates `caps = plen x nslots` i32 plus five more arrays and zero-fills them; a per-document loop over `find` re-pays it each call (no measurement taken — churn shape, not a wall claim) | Carry the scratch on the matcher (a `Matcher` value holding `Regex` + `Scratch`, or scratch fields on `Regex` itself) — `findAll` already proves reuse across scans is sound (one scratch, many `scanOnce`) | Allocation churn for repeated regex calls | Low: rho-side std change; the generation stamps already make reuse across scans sound |
| 6 | `pruneLinkedModule` assembles the rewritten module as `number[]` pushed one byte at a time (`link.ts` out/codeOut/dataOut) | ~8 bytes of heap per module byte plus the final `Uint8Array` copy — a multi-MB dependency links with a several-x module-size transient (named and left open by `complexity-survey-2026-12-23.json` retention row; not fixed there) | A chunked writer (grow-a-`Uint8Array`-by-doubling, or a segment list copied once) | Host-side link memory transient (CLI-side linking, not compile) | Low: byte-identity is the pin (`link.test` + the byte-identity laws) |
| 7 | Core type registry intern is a linear scan (`wasm/emit/module.ts:2051-2060`) over a fixed 2048-entry region (`dynamiccore.ts:70`) | O(entries) per registration; a link chain filling the table pays ~2M entry checks at instantiation — bounded by the documented capacity wall, so the absolute cost stays small | The repo's own slot-hash/probe law (`strhash-map.md`) applied to the registry region | Instantiation latency, only near the 2048-entry wall | Low, and only worth taking alongside another registry change |
| 8 | Dogfooding census (weighted LOW per the survey's law) | The paying sites already exist: `packages/core/builtins/mod.rho` is rho compiled through the real pipeline; all of `std/` is rho; every pin is a rho test; `std/regex` itself is a Pike VM written in rho | None new — see the dogfooding section below for the two candidates examined and refused | — | — |

## 1. The wide-array drop strand (measured)

The drop walk recycles an array's element buffer by the object's tag. Byte
arrays carry their own tag and state `cap*1`; every other scalar array —
wide i64/f64 arrays included — states `cap*4`, because "wide scalar arrays
carry no width tag" (`wasm/emit/drop.ts:231-237`, law comment
`wasm/emit/alloc.ts:91-95`). The mem-survey listed the understatement as
"fine" because it is SOUND (a block is only ever listed at or below its true
class). What the survey did not name is the footprint consequence: the
exact-class free lists never split a block, so a block listed one class
below its bump reservation can never serve its own class again.

The consequence is leak-shaped, and the probe measures it: a program that
creates, fills (256 slots) and drops one `Array[f64]` per iteration, 20,000
iterations, grows linear memory by **818 pages** (~53.6 MB, ~2.7 KB per
iteration with grow slack) while the byte-identical `Array[i32]` twin grows
**0 pages**; `__rho_live_objects()` is 0 on both sides (the blocks DO reach
free lists — at the wrong class). `rho_array_push`'s own realloc growth
states `cap * slot.size` exactly (`wasm/emit/collections.ts:345-424`), so
the strand is purely the drop walk's statement.

Under churn the effect is the full buffer: the next iteration's wide
allocation needs the dropped buffer's true class, the mis-listed block
cannot serve it, and the bump pointer advances one buffer per cycle. Today's
bench corpus doesn't churn-drop wide arrays in loops (the mem-survey's
footprint table has no wide-array churn row — this probe is its missing
row), but the shape is a legal program, and the growth is unbounded.

Fix: one extra tag value so the drop walk states `cap*8` for wide slots —
the tag space already distinguishes arrays three ways (`ARRAY_TYPE_TAG = 1`,
`ARRAY_HEAP_TYPE_TAG = 2`, `ARRAY_BYTE_TYPE_TAG = 10`, `types.ts:922-937`),
so a fourth value follows the established pattern, and the push bodies know
`slot.size` at emit time while the object header's tag word is the only
dispatch point the drop walk reads. The guard recipe exists:
`mem/reentry-reuse` plus a white-box free-list walk in the
`mem/string-cap-word-law` style, with this probe's wide-array churn shape
added to the claimcheck set. Expected win: the churn shape goes from linear
growth to the i32 twin's flat 0 pages.

## 2. constprop's per-arm table clones — the next compile-speed lever the compspeed record points at

`compspeed-before.json` recorded the coalesce quadratic (90,058 ms phase
total) that the binary-search veto-query rewrite fixed; `compspeed-after.json`
is the post-fix tree, and its phase totals name the next lever plainly:

- `constprop` 1752.6 ms of ~4,843 ms phase totals (36%) — the largest phase,
  4.2x the next (emit 421.0; check 333.9, rc 294.7, coalesce 285.2, devirt
  227.6 follow);
- on the quadratic-stress fixture itself (gen/match-20000), constprop is
  1425.3 ms of the 2,798.5 ms wall — 51%.

The shape is in the pass's dataflow law: `if` arms "run on clones of the
entry table", and a lowered match "nests one `if` per arm" with "the arms
[cloning] the entry table" (`constprop.ts:1299-1330`). The table is capped
at `BLOCKING_TABLE_CAP = 512` entries, so a 20,000-arm match clones up to
512 entries 20,000 times — ~10.24M entry copies for one function, plus the
per-arm merge walks. The cap keeps the memory bounded, not the work.

The fix shape: arms in a match dispatch almost never WRITE between arms
before the join, so the parent table can be shared read-only and copied
lazily on first write (copy-on-write), or the arms can run mark-on-write
against a shared map with the merge law applied at the join. The invariant
that must survive verbatim is the merge law's killed-at-join rule ("a
binding an arm KILLED joins as killed — never as the pre-branch value") —
a COW clone preserves it by construction (writes fork the table; the join
reads forked or parent identically), but the pass's exactness pins and the
existing tests are the guard. Win class: compile latency on match-heavy and
machine-generated code, the shape the compspeed fixture models.

## 3. `rho run` rides no cache — the cache record's own next lever

The shared compile cache (`.rho-cache/`, `packages/cli/src/cache.ts`) is
explicitly built for "every host that compiles a `.rho` file": build,
register, and the vite/esbuild/webpack plugins (`cli.ts:5717`, `5860`).
The run paths compile fresh: project-mode `rho run` at `cli.ts:6228`
(through `compileManifestEntry`, not the cache), file-mode at
`cli.ts:6303` — only the deliberately-own-its-shape builds (`--report`,
`--coverage`, the run's leak-check allocation log) have a written
always-compile law (`cli.ts:5706-5709`, `4556-4560`, `6200-6206`).

Cost today: a plain `rho run` pays the full compile every invocation,
including its imported std closure (the whole std tree is 2.36 MB of rho
source across 166 files, measured byte counts; a program's closure is the
subset it imports). The compspeed record's walls (showcase
programs at hundreds of ms per compile on the loaded machine; the
incremental record's cold compile of a 2,000-file project at 40.3 s) name
the order of magnitude; no quiet-machine run wall is recorded, so the note
claims only the shape: compile dominates a warm-cache run's fixed cost.
The test suite's spawn-heavy legs (`rho test` and the std suites spawn the
CLI per case, per AGENTS.md) multiply the same fixed cost.

Fix: `rhoCachedProjectCompile` for plain runs — the cache key already
captures "the host's mode and the resolved emit options (debug, features,
define, the memory shape — everything the emitter reads)" plus the whole
import closure's content hashes, so a run-mode entry answers byte-identical
bytes by the same construction the build path pins. Risk: low. The one
design decision is where the run's own build-option derivations (mode
mapping, `--opt` overrides) enter the key — they are emit options the key
already spells.

## 4. Incremental lowering: the verify pass is the cost — the incremental record's own next lever

`lab/results/incremental-scaling.json` (2,000 files, ~22,002 functions, one
leaf edit): cold 40,325 ms; incremental 21,795.7 ms (lowered 3, reused
21,999, byte-identical to the full oracle); **fullRecompile 8,032.5 ms**.
The incremental path is 2.7x SLOWER than not using it: the replay machinery
works (3 lowerings, 21,999 replays, byte-identical), but the layer's
verify-then-use law re-hashes every function's lowering inputs on every
rebuild — the canonical AST walk, the resolved-view walk, and the callee
fingerprint chain, 22,002 times, against a from-scratch compile that does
no fingerprinting at all.

The next lever the record points at: a file-level dirty short-circuit
ahead of the per-function fingerprints. If a file's content hash equals the
recorded compile's AND the stored fingerprint hashes of its functions'
resolved callees are unchanged, the file's functions reuse their recorded
fingerprints by mixing stored hashes (cheap integer mixing), and only the
functions on the callee-chain from the edit re-walk their ASTs and resolved
views. The edit's closure (the leaf, its entry, main — the recorded
`loweredNames`) still re-fingerprints exactly as today. The law to keep is
the layer's own: stale hits are the worst bug, so the short-circuit must
ride the same identity-order normalization the fingerprints live by (a
moved function still moves its file's hash only if its TEXT moved — the
fingerprint's local-start-offset input makes per-function verification the
safe default; the short-circuit is the fast path that must prove text
identity first). Win class: watch-mode rebuild latency at project scale;
the pin (`test/incremental-scaling.test.ts`) carries the wall-pins law so
the gate would hold the lever honest.

## 5. std/regex: the Pike VM is clean; the scratch is per call

`std/regex` (the stdalg census's text never names it —
the census's unit walk predates the regex unit's arrival, so this unit was
re-read here rather than trusted to the census). The matcher is a Pike VM:
lock-free thread lists with generation stamps,
leftmost-first priority, an explicit cut at the first match (`vm.rho`) —
the worst case is O(text x prog), no catastrophic backtracking exists, and
`parse.rho`'s nesting is budgeted (`maxDepth() -> 100`). Nothing
super-linear to fix.

The open cost is allocation churn: every public entry (`isMatch`, `find`,
`findAll`) builds a fresh `Scratch` — `caps` alone is `prog_len x
(2*nGroups+2)` i32, zero-filled by the allocator, plus gen, stack, two
thread lists, mCaps and cell. A tokenizer calling `find` per line re-pays
the whole build per call. The reuse-soundness proof already exists in the
unit: `findAll` runs many `scanOnce` calls over ONE scratch (the generation
stamp advances per scan), so carrying the scratch across calls is the same
mechanism with a longer lifetime. The rho-expressible fix is a `Matcher`
value (Regex + Scratch) or scratch fields on `Regex` itself. Win class:
allocation churn on repeated calls; risk: low, rho-side, std tests pin the
answers.

## 6. Host-side inventory — what the survey checked and cleared

- **Runtime live-handle table**: the generated
  glue keeps `__handles` as a per-TYPE Map (struct name → accept/wrap
  pair, `glue.ts:3423`) — one entry per HANDLE-exported struct, not
  per instance. Instances register with a `FinalizationRegistry`
  (`glue.ts:3425`) whose fallback release fires only for undisposed
  instances, and `dispose()` unregisters before releasing
  (`glue.ts:4090`). Sound and small; no growth lever.
- **Glue per-export wrappers**: the generated glue is the validation layer
  (every parameter checked in JS before anything crosses). The only size
  record is `vite-shape.json`: 7,447 JS bytes of glue beside a 1,407-byte
  wasm module for the shakeable-glue fixture — the glue outweighs the
  module at toy size, which is the accepted price of the boundary-enforcement
  law; the wrapper bytes scale linearly with exports and there is no
  measured workload where they bind. No lever taken.
- **`bridgeCache`** (`runtime/src/bridges.ts:61`): a Map keyed by signature
  string holding compiled bridge modules — bounded by distinct signatures;
  fine.
- **Core instance registry growth**: none — the registry region is FIXED
  capacity (2048 shapes, `dynamiccore.ts:70`, a documented load-time wall
  that refuses, never wraps). The only shape there is finding #7's linear
  intern scan.
- **Runtime value walk** (`runtime/src/walk.ts`, 938 lines): the composite
  check/build/read trio is per-call linear in the value's shape with the
  span law checked before the first byte moves; no caching layer exists to
  grow.
- **`complexity-survey` acquittals stand** on this tree: the survey's
  fixed-and-proven sites (strpool/constpool flush runs, link door maps,
  diagnostics registry, escape merge recognition) are all in master at the
  fork point; the spot-checks added here (inline.ts rebuilds its
  output list in one pass — no splice-quadratic; coalesce's veto query is
  the binary search) found nothing new.

## 7. Memory model recap — what the prior surveys settled, so no one re-proposes

Settled by `mem-survey.md` + `mem-levers.md` + `strgrow.json` + `strhash-map.md`:
the 12-byte header, the fine-band size classes (32
classes, worst-case waste 18.75% at ≤256 B), the string grow-to-class law,
the slot-hash probe tables, the free-list laws (LIFO exact-class, no-split,
zeroing). Refused with measured reasons and NOT re-opened here: lazy
map/set tables and empty-array starter trims (no beneficiary workload),
growth-law and grow-slack changes (the wall-time law on every kernel for a
peak-pages win churn already claws back). The standing NAMED-but-unbuilt
memory lever remains the escape prototype's stack-allocation design
(`escape-analysis.md` §"Design", scalar replacement being its narrower
sibling): for qualified non-escaping structs it removes the alloc/drop
cycle and, in its second cut, the 12-byte header per object — the
`live-struct3-50k`-class footprint rows are its ready-made probes. That is
prior art's lever, listed here only so the ranking names it as the
footprint lever above #6/#7 for any pass choosing by win size.

## 8. Dogfooding census (weighted LOW)

The survey's law: flag only sites where using the in-repo rho language pays.
The paying sites exist — `packages/core/builtins/mod.rho`
(the builtin method surface as rho source, compiled through the real
pipeline), all of `std/` and `rho-libs` (regex's Pike VM included), every
test pin as a rho program, every showcased claim through `examples/`. Two
candidates examined and refused:

- **`packages/cli/src/toml.ts` (406 lines) vs `std/toml`**: the CLI needs
  `rho.toml` BEFORE it can compile anything; serving the manifest parser
  through std/toml would put a std compile (hundreds of ms, the compspeed
  shape) in front of every invocation, or a bootstrap circle into the
  build. Refused — the bootstrap problem is the whole argument.
- **LSP manifest handling**: `packages/lsp/src/manifest.ts` imports the
  CLI's shared surface (`@play-rho/cli/std`) rather than re-rolling TOML —
  no duplication to consolidate.

The one new rho-expressible lever this survey adds is finding #5 (the
regex scratch) — a std-side fix where the language's own struct aliasing
is exactly the right tool.

## Provenance

- New measurement: `lab/optsurvey-wide-drop.mjs` (page-delta channel only —
  no wall numbers), record `lab/results/wide-drop-strand.json`, ledger row
  appended to `lab/walls-ledger.json` (census kind, "no walls in the
  file").
- Everything else cites existing records: `lab/results/compspeed-after.json`,
  `compspeed-before.json`, `incremental-scaling.json`, `vite-shape.json`,
  `complexity-survey-2026-12-23.json`, `engine-startup.json` (engine-side
  startup sub-3 ms per kernel — the run-path fixed cost is compile, not
  instantiate), `stdalg.json`, and the notes listed in the header.
- Tree: master at the survey's fork point (the wide-drop probe's record
  carries the run).
