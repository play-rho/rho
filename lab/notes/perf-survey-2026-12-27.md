# Performance survey 2026-12-27 — compiler, CLI, LSP and std hot paths

A read-only footprint-and-complexity sweep over `packages/compiler/src`, the
CLI, the LSP and the std rho sources, on `lane-perfsurv` @ `42e6f7292`
(master tip). Every landed lever named in the brief was excluded from the
candidate list before the sweep started (see "Already landed, not
re-proposed" below), and the previously surveyed quadratic sites
(`lab/results/complexity-survey-2026-12-23.json` + its cures, the
did-you-mean gate in `lab/notes/suggest-quadratic.md`) were re-checked only
to confirm they still hold.

## Method

Two CPU profiles through the real compiled pipeline (release build of
`@play-rho/compiler`), both on a loaded machine (load 1m ≈ 10.9 on 12
cores) — so only within-profile shares are quoted, never walls:

- `node --cpu-prof lab/compspeed-profile.mjs --repeat 4 --only showcase/imgkit,showcase/logsum,unit/geom,examples/arc-dial,unit/json`
  — the backend pass sequence phase by phase.
- `node --cpu-prof lab/lexparse-profile.mjs 3` — the frontend (lex + parse +
  check) on its three legs (150-file scale project, 20k-arm wide match,
  midsize example).
- `node --cpu-prof <driver over buildProject> showcase/imgkit/main.rho` —
  the per-keystroke analog at its worst realistic size (check min 239 ms
  unprofiled): a real multi-file showcase project, zero `#[real_time]` and
  zero worker attributes.

One focused wall measurement for the single-file path
(`check()` on `examples/parallel-filter.rho`, min-of-9 after 3 warm-ups) and
one pool-size probe over five real programs through `lowerModule` +
`emitWasm` (script inline in the finding). Headline phase shares from the
corpus profile (profile-inclusive): emit 11.9 %, check 11.4 %, constprop
13.4 %, rc 7.5 % — the backend is well spread; the frontend's check phase
is where every finding below sits, and it is the path the LSP keystroke,
`rho check` and every one-shot compile pay.

Complexity candidates were hunted by inspection over the parser, checker,
lowering, emit, project loader, incremental layer, CLI cache/watch, LSP
analysis and the std rho sources, with the classic shapes grepped for
(`.includes`/`.find`/`.filter` inside loops, per-iteration allocation,
repeated full scans, string key-building in memoized lookups). Every
surviving candidate below is measured; every bounded one is listed in
"Acquitted here" so the next lane does not re-tread them.

---

## Finding 1 — the `#[real_time]` proof walks every function body on every compile, even with zero marked functions

**Evidence.** `checker.checkRealTimeFunctions(module)` is called
unconditionally in the check postlude (`packages/compiler/src/checker.ts:330`);
its only internal gate is `errorCount > 0`
(`packages/compiler/src/checker/realtime.ts:291-293`). Step 1 then runs
`realTimeSitesOf(decl)` — a full recursive AST walk — for **every** entry of
`fnDecls` (`realtime.ts:316-320`, the walk at `realtime.ts:421+`), and step
2 builds the call-graph fixpoint over all of it. When no function carries
`#[real_time]`, the marks map built in step 3 is empty and none of that
work can produce a diagnostic: it is pure waste, and it is the largest
single gateable line in the check profile.

Measured (imgkit project check profile, the keystroke analog):
`walkExpr` (realtime's own walker) **210.3 ms self**, `realTimeSitesOf`
**256.9 ms inclusive**, `checkRealTimeFunctions` **260.3 ms inclusive =
6.2 % of the whole check**. On the three-leg frontend corpus
(`lexparse-profile`, all legs mark-free): 44.7 ms inclusive of 484 ms
`checkModule` inclusive = **9.2 % of the check phase**.

**Payoff class.** 6–9 % of every `check` (LSP keystroke, `rho check`,
one-shot compile's check phase), linear in program size. Zero-risk: the
skip is provably output-identical (no marks ⇒ no refusal can exist).

**One recommendation.** Gate steps 1–3 on the mark existing: compute
`hasMark` while scanning (one pass over `fnDecls`' `decl.attributes` arrays
— attribute arrays only, no body walks), and `return` before step 1 when no
FnDecl carries `real_time`. The misplaced-attribute item loop above it
(E0242 on non-function items) stays unconditional — it is the one part that
can fire without a marked function.

**Measure plan.** `node lab/compspeed-profile.mjs --json out.json --only
showcase/imgkit,showcase/logsum,examples/arc-dial` before/after — the
`check` phase drops by the finding's share with every other phase
byte-identical; `lab/lexparse-ab.mjs`'s midsize leg for the keystroke path.
Byte identity: the wasmparity sweep (`node tools/wasmparity.mjs`) — no wasm
byte can move; golden diagnostics unchanged (compiler suite, incl.
`realtime` tests for the marked shapes).

## Finding 2 — the front end lexes the same source twice per load; up to four times with lints on

**Evidence.** `attachDocRuns` opens with `const comments =
scanComments(source)` (`packages/compiler/src/project.ts:698`), and
`scanComments` is `tokenize(source, onComment)` over the whole file
(`packages/compiler/src/lexer.ts:1663-1669`). The parse it accompanies
already tokenized the identical text: `parse` calls
`tokenize(source, undefined, spanBase)` (`packages/compiler/src/parser.ts:5758`)
— the `undefined` is exactly the `onComment` hook the lexer exposes
(`lexer.ts:612-618`, comments are already collected per token scan). The
same twin exists on the single-file path (`packages/compiler/src/index.ts:247`
— the playground keystroke path), and the two comment-hungry lints re-scan
again when their voice enables them (`packages/compiler/src/lints.ts:181`,
`:306` — `redundantCastLints`, `unwrapOrLints`).

Measured: `attachDocRuns` is **273.8 ms inclusive = 6.5 % of the imgkit
project check profile**, essentially all of it the duplicate lex. On the
single-file wall probe: one `tokenize` of `parallel-filter.rho` is 11 % of
a whole `check()` — the doc-attach twin makes the file's lex share 2/11 of
the keystroke check instead of 1/11, before the lint legs add their own.

**Payoff class.** ~6.5 % of every project check, ~10 % of every single-file
keystroke check, up to ~20 % when both lint rules are voiced. Linear in
source size; the largest files benefit most.

**One recommendation.** Collect comments during the parse itself: add the
comment collector to `ParseOptions` (the loader and the single-file path
pass one in; `parse` hands it to `tokenize`'s existing `onComment`
parameter) and change `attachDocRuns`, `redundantCastLints` and
`unwrapOrLints` to take the `CommentToken[]` instead of re-lexing from the
source. Coordinate law to preserve: today `scanComments` answers
file-local offsets while item spans may be composite (`attachDocRuns`
subtracts `base` at `project.ts:702`); a spanBase parse's onComment
stream is born composite (`lexer.ts:1496-1497` shifts it), so the threaded
array carries the parse's own coordinate space and each caller compares
against spans in that same space. Comment text, run membership and every
diagnostic stay byte-identical.

**Measure plan.** The imgkit `buildProject` driver before/after
(attachDocRuns' line collapses); `lab/lexparse-profile.mjs` midsize leg for
the single-file path. The doc-run unit (`doc-text` tests,
`tools/examples.test.mjs`'s doc-riding examples) and the lint fixtures pin
the outputs; the wasmparity sweep pins the bytes.

## Finding 3 — `lintName` builds a dedupe key string for every declaration before testing any violation

**Evidence.** `packages/compiler/src/checker/env.ts:170-177`: every
`lintName` call — one per local declaration (`env.ts:405`), per function,
type, member (17 call sites across `items.ts`, `impls.ts`, `assoc.ts`) —
first builds `` `${nameSpan.start}:${name}` `` (a fresh template string,
then a string-hash Set lookup) and only afterwards tests whether the name
breaks any law. The overwhelming majority of names violate nothing, so the
key string and its hash are pure per-declaration overhead riding the check
of every program.

Measured: `lintName` **self time** 48.8 ms on the three-leg frontend corpus
(≈ 10 % of `checkModule` inclusive) and **115.3 ms self on imgkit** (2.7 %
of the whole check profile) — and it is also one of the feeds of that
profile's 518.5 ms GC line.

**Payoff class.** 2–10 % of the check phase depending on
declaration density; a string-garbage reduction on every compile.

**One recommendation.** Test the violation predicate first and consult the
dedupe set only on a hit: for "type"/"member" that is `isStylePascalCase(bare)`,
for the underscore laws it is `bare.includes("_")` plus the three
exemptions already spelled — all cheap character tests. When a violation is
found, build the key (or key a `Set<number>` on `nameSpan.start` alone —
spans are per-declaration unique) and keep today's early-return. Dedupe
semantics are unchanged: the set is only ever written inside the violation
branch (`env.ts:197`), so a non-violating name can never be a hit.

**Measure plan.** `lab/lexparse-profile.mjs` scale + midsize legs before
after (the lintName line is directly attributable); the naming-lint tests
pin every warning, its clause and its fix data.

## Finding 4 — Option/Result/tuple synthesis rebuilds spelling key strings on every call

**Evidence.** `getOrCreateResult` keys the interned enum by
`` `Result[${typeName(okType)}, ${typeName(errType)}]` `` and
`getOrCreateOption` by `` `Option[${typeName(inner)}]` ``
(`packages/compiler/src/types.ts:1978-1979`, `:1912-1913`), `tupleType` by
`` `(${elems.map(typeName).join(", ")})` `` (`:2158-2159`) — built and
hashed **on every call**, hit or miss. The `?` operator, every
Option-returning builtin/method and every tuple expression go through
these (17 `getOrCreateOption` call sites; `overloads.ts:699`,
`methods-enum.ts:139`, `async.ts:517/579/592` for Result). On the imgkit
profile, `typeName`'s 59.3 ms self time has **exactly one parent:
`getOrCreateResult`** — the cache-hit path is paying two `typeName` walks,
a three-piece string concat and a fresh-string hash per `?` site.

**Payoff class.** ~1.5 % of check wall on `?`-heavy code plus a
proportional cut of the string garbage behind the check's GC share;
largest on Result/Option-dense code (the std sources themselves qualify).

**One recommendation.** Add an identity-keyed memo in front of the
spelling-keyed intern: `Map<RhoType, EnumType>` for Option (primitive
types are interned singletons — the dominant inner types hit on one
pointer compare), a nested `Map<RhoType, Map<RhoType, EnumType>>` for
Result. A miss falls through to today's string-keyed `named` lookup, so
behavior is unchanged for every shape (fresh composite type objects simply
always take the slow path they already take).

**Measure plan.** The imgkit driver and `lab/compspeed-profile.mjs --only
unit/json,unit/decimal` (Result-heavy units) before/after; `types.ts`'s
interning tests plus the full compiler suite for the golden diagnostics
(the mangled names and `named` registrations must not move).

## Finding 5 — `noteLocalUse` allocates a filtered array per local read

**Evidence.** `packages/compiler/src/checker/env.ts:616`: every identifier
read of a local binding (`expressions.ts:351` — i.e. every use of every
variable) runs
`this.captureRecorders.filter((r) => r.baseDepth > binding.scopeIndex)`,
allocating a fresh array even when `captureRecorders` is empty — the common
shape, since any function without an enclosing closure literal has zero
recorders for its whole body. The `some(...)` siblings
(`indexing.ts:115/711/959`, `method-values.ts:330`) already avoid the
allocation; this one filter does not.

Measured: `noteLocalUse` **42.1 ms self = 8.7 % of `checkModule`
inclusive** on the read-heavy synthetic legs (scale leg's
`acc += ...`-shaped functions); correspondingly small on imgkit (~1 ms —
its reads sit under match/builtin paths that dominate instead). The cost
is real but shape-dependent: hottest on flat, read-heavy code, which is
also what generated and numeric code looks like.

**Payoff class.** Up to ~9 % of the check phase on read-heavy shapes, one
allocation per variable use removed everywhere.

**One recommendation.** Early-exit before the filter: when
`this.captureRecorders.length === 0`, run the existing `active.length === 0`
body (the moved-slice/moved-await/moved-into-closure checks at
`env.ts:617-650`) and return — a pure code motion of the branch that
already exists below the filter. The recorder stack is push/pop-scoped
(`closures.ts:232/258`), so `length === 0` is exactly "no closure is being
checked anywhere up the frame stack" and the answer is bit-identical.

**Measure plan.** `lab/lexparse-profile.mjs` scale leg before/after (the
`acc`-chain shape maximizes the line); closure/capture tests
(`closure-infer`, `closures`) pin every capture diagnostic.

## Finding 6 — `typesEqual` has no pointer-equality fast path

**Evidence.** `packages/compiler/src/types.ts:1079-1082`: the function
opens with kind-tag compares and walks per-kind fields; `unify` calls it
for every assignment, argument and operator operand
(`checker/types.ts:255`), and it recurses through array/map/fn structure.
Primitive types are interned singletons (`types.ts:1810-1818`), so the
single most common comparison — two scalars — is a pointer equality the
switch re-derives structurally every time. imgkit: `unify` **72.2 ms
self**, one of the check's innermost frames.

**Payoff class.** 1–2 % of check wall plus its share of the GC line; a
one-line change.

**One recommendation.** First line of `typesEqual`: `if (a === b) return
true;` — pointer-equal objects share every field, so the answer is
identical (including the error-poison law, which returns true on
kind-equality anyway). Also consider the same guard at `unify`'s top
before the error checks.

**Measure plan.** The imgkit driver and the three-leg frontend profile
before/after; `types.test`'s equality battery plus the full suite for the
golden diagnostics (a false `true` would surface as a wrong-accept, and
the suite's negative typing cases cover those shapes).

## Finding 7 — the static string pool rides `number[]`: ~8 bytes of host heap per pool byte, plus a dead per-entry array

**Evidence.** `addString` converts each literal's UTF-8 encoding with
`Array.from(new TextEncoder().encode(value))`
(`packages/compiler/src/lower/core.ts:552`) and appends it into
`poolBytes: number[]` (`:559`, `:593-595`) — a V8 `PACKED_SMI` array costs
~8 bytes per element, so the pool occupies ~8–10× its byte weight in host
heap from lowering until emit ends (`ir.ts:1433`, the pool lives on the IR
module by design). In addition, `lower.ts:486-497` rebuilds the entries
Map for the IR module and gives every entry a fresh `bytes: []` — a field
no reader ever touches (grep over `wasm/emit/*`: only `pool.bytes` and
`constPool.objects[].bytes` are consumed; `StringPoolEntry.bytes` has no
reader).

Measured pool sizes through the real pipeline (5-program probe): imgkit
23,420 bytes, logsum 8,568, heart-svg 7,516, regex-log 4,252, nn-train
2,536 — the repo's own corpus pays at most ~0.2 MB of extra heap, so this
is not a repo-corpus wall lever. But the cost is linear in the pool's byte
weight, and user programs embed assets as string/aggregate constants (the
pool is also where a big embedded JSON or base64 blob lands), where a 1 MB
constant costs ~8 MB of transient compiler heap today.

**Payoff class.** Host-memory footprint, ~8× on the pool's own weight;
scales with user data, flat on the repo corpus. A wall side-effect
(segment copies stop walking per-element `push`) is possible but unmeasured.

**One recommendation.** Make `poolBytes` a growable `Uint8Array`
(`ByteWriter` already exists for exactly this shape), keep `addString`'s
per-literal layout identical, and have `planStringPoolSegments` slice
`subarray` views instead of per-byte copies into `number[]` segments;
delete the dead `bytes: []` from the entries rebuild. The datasection
serializer already accepts typed arrays (`encoder.ts:175-188`).

**Measure plan.** A new kernel in the compspeed corpus shape: one program
embedding a ~1 MB `const` string, measuring `process.memoryUsage().heapUsed`
peak across lower+emit with `global.gc()` between legs (the
`lab/results/complexity-survey-2026-12-23.json` retention harness's
method), before/after; `lab/results/walls-*.json`'s kernel set re-run for
wall no-regression; byte identity via the wasmparity sweep (the emitted
wasm must not move — the layout bytes are the same, only the container
changes).

---

## Acquitted here (bounded or already cured — do not re-audit)

- **Parser**: no quadratic shapes found. Loop labels ride a tiny array
  (`parser.ts:3601`); `exprToAssignTarget`'s self time is ordinary object
  construction; recovery paths terminate in the token stream.
- **Match coverage**: `unreachableByEarlier` is bucketed per variant/struct
  with per-literal/range Sets (`checker/coverage.ts:149-179`), the
  one-pass form of the pairwise check — linear in arms per bucket.
  `foldCoverer` shows 93.7 ms self on imgkit because imgkit matches a lot;
  its shape is linear.
- **Monomorphization**: bounded by `MAX_MANGLED_NAME_LENGTH` /
  `MAX_INSTANTIATION_DEPTH` (`checker/mono.ts:243-257`); the pending drain
  is a head-cursor FIFO (acquitted in the previous survey).
- **Inline/devirt/constprop/coalesce**: all carry written budgets
  (`inline.ts:130-174`, `devirt-inter.ts`'s caps, coalesce's DFS-tick veto
  snapshot with binary search at `coalesce.ts:379-450` — the comment
  records the 20k-arm quadratic it replaced).
- **Emitter**: ~16 `for (const fn of keptFuncs)` passes in `emitWasm` are
  each linear and each single-purpose; `planFunc`'s per-function Maps/Sets
  are O(1) per function. The strpool/constpool/link quadratic site cures
  from 2026-12-23 are in place (re-verified: `link.ts:414-434` now assembles
  through `ByteWriter` — the number[] follow-up lever the old survey
  recorded has since landed).
- **Hashtable runtime**: doubling rehash at the 0.75 load factor with
  tombstone-dropping compaction (`wasm/emit/hashtable.ts:476-540`) —
  amortized O(1), the documented law.
- **std rho sources**: `sort.rho` is a bottom-up merge sort; `iter/lazy`
  views are materialized once; `json/write` is a stack walk;
  `omap.rho`'s flat-array insert is linear by documented design. The
  per-char string-append lever across std is already mapped with its
  measured refusal of source-level rewrites (`lab/notes/std-string-append-sites.md`)
  — its compiler-side lever remains open and is NOT re-proposed here.
- **CLI**: boot laziness landed (`lab/results/cliboot-lazycli.json`);
  `cache.ts` is file/JSON-bound, cold-path; `watch.ts` rebuilds through the
  same check path.
- **LSP**: per-session parsed-module cache validated against served text
  (`analysisJob.ts` AnalysisIo.parsedModules); the extra `shiftSpans`
  structural copies only run for fresh parses under a supply — the
  born-composite lever already removed them from the no-supply path.
- **`mergeModules`/namespace**: registration is Map/Set-based
  (`project.ts:1209-1278`); the rewriter's `moduleOfName` string slicing is
  linear per reference with small constants.

## Already landed, not re-proposed

Lexer character-class inlining (`890466b65`), span-base born-composite
parse (`lab/results/spanbase-ab.json`, twin window `spanbase-ab-twin.json`),
unboxed `Array[S]` inline elements, devirtualization, GVN + const-prop
(landed, gated off), width memoization, presizing, method-sugar adoption,
receiver-length tracking, plus the allocator fine band and the grow-to-class
string law (`lab/notes/mem-levers.md`, `lab/notes/mem-survey.md`), the
strhash probe and control bytes (`lab/notes/strhash-map.md`), the
did-you-mean budget gate and length window (`lab/notes/suggest-quadratic.md`),
the strpool/constpool/link/diagnostics map cures
(`lab/results/complexity-survey-2026-12-23.json`), and CLI lazy boot
(`lab/results/cliboot-lazycli.json`).

## Provenance

Profiles were taken in this session against the release build of this tree
(`pnpm --filter @play-rho/compiler build`); the harnesses cited are the
tracked ones (`lab/compspeed-profile.mjs`, `lab/lexparse-profile.mjs`,
`lab/lexparse-ab.mjs`, `tools/wasmparity.mjs`, `tools/claimcheck.mjs`) and
re-running them reproduces the shares (ratios only — the session's machine
carried sibling lanes at load 1m ≈ 11, so no absolute wall in this note is
comparable to `lab/results/baseline.json`'s quiet-window numbers). The
single-file `check()` vs `tokenize()` probe and the pool-size probe were
one-off scripts against `packages/compiler/dist`; their shapes are stated
inline in the findings. No tracked file outside this note was touched.
