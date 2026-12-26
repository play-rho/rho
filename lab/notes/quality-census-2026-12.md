# Quality census — 2026-12 (the 0.1.0 hardening pass's ranked findings)

A read-only sweep over the toolchain for the hardening pass: complexity
hotspots the suite's soak pins do not watch, memory levers newer than
`mem-survey.md` / `mem-levers.md`, dogfood gaps outside the merges that
already swept std and the five method-surface libraries, and test-coverage
gaps in the big suites. Nothing here re-reports a cured site: the coalesce
pass's quadratic, the constprop per-arm clone storm (cured by copy-on-write;
its chain-flatten successor was refuted and recorded in
`lab/notes/constprop-flatten.md`), the did-you-mean error-path quadratic
(`lab/notes/suggest-quadratic.md`), the incremental re-fingerprint walk
(cured by the file-hash dirty short-circuit in `incremental.ts`), and
`rho run` riding no cache (cured: the run paths read `.rho-cache/` through
`cachedRunProject`) were all checked and excluded.

In flight, deliberately not audited (other lanes own them right now):
`packages/compiler/src/vec.ts`, the checker's SIMD surfaces and
`packages/std/src/simd*` and the simd test drivers, `packages/rho-libs/`
`audio`, `graphics`, `nn`, `kernels` and `ndarray`, `README.md`, the CLI
scaffolds, and the site's docs pages. One incidental touch: the scan shape
of finding 1.2 exists in `vec.ts:463` too (`plan.list.indexOf(plan.loop)`),
which the vectorizer's owner can take for free.

Ranks: P0 act now (none earned it), P1 high, P2 medium, P3 low/bulk.

## 1. Complexity hotspots (compiler / CLI / LSP)

### 1.1 — LSP answers per-use enclosing-fn queries with an O(items) walk; the binary-search index already exists — P2

- **Where**: `packages/lsp/src/analysis/locals.ts:153`
  (`findEnclosingFnWalk`), called once per use site from
  `packages/lsp/src/analysis/calls.ts:200` (`incomingCallGroups` loops over
  `collectProjectReferences`' output and resolves each use's enclosing fn)
  and `packages/lsp/src/analysis/refactors.ts:261` and `:288`.
- **What**: the walk scans `module.items` (and every impl's methods) with
  span tests until one contains the offset. `incomingCallGroups` therefore
  costs O(uses x items) per incoming-calls request: a 2,000-item document
  with 5,000 collected references does ten million span comparisons for one
  request, on the UI thread the server serves.
- **Why it matters**: the exactness baseline's own doc comment says the
  sorted interval index (`packages/lsp/src/analysis/visibility-index.ts:1014`,
  `findEnclosingFn`, binary search) encodes the same scan — the walk is the
  fallback, and the request path fell back to it. Everything else in the
  call-hierarchy path (grouping, per-file bases, reference collection) is
  already Map- or record-driven; this is the one linear-per-use survivor.
- **Cure**: route `calls.ts` and `refactors.ts` through `findEnclosingFn`
  (the index builds once per analysis), keeping `findEnclosingFnWalk` only
  as the no-index fallback it documents itself to be. The two answers are
  the same law, so the pin is byte-equal incoming-calls output over the
  existing call-hierarchy tests plus one 2,000-item synthetic document.

### 1.2 — unswitch/unroll candidate gates re-derive positions by identity scan — P2

- **Where**: `packages/compiler/src/unroll.ts:195` and
  `packages/compiler/src/unswitch.ts:362` (both `writePrecedesLoop`
  closures: `levelList.indexOf(producer.instr)`), `unroll.ts:457` and
  `:482` (`list.indexOf(loop)` per job), `unswitch.ts:670`
  (`body.indexOf(prod.instr)` per chain member), `unswitch.ts:722`
  (`loop.body.indexOf(ifNode)` per candidate), plus the per-candidate
  reader-law walks `unswitch.ts:638`, `:662`, `:689`
  (`readCount`/`writeCountIn` over `loop.condInstrs` + `body` once per
  local per candidate).
- **What**: each candidate loop's gate re-finds instructions and re-walks
  the loop body by object-identity linear scan. Per candidate the cost is
  O(chain x loop-body); across a function with C candidates it is
  O(C x body). The rewrites are bounded per loop, so nothing here is
  quadratic in the whole function — but no soak pin watches these gates
  (the cadence shapes in `scaling.test.ts` are many-functions, big-match,
  generic-heavy, string-heavy, wide-struct, instances; none drives deep
  unswitch chains or a wide fill/copy candidate field), so a regression
  that, say, walks the whole function per candidate would land unnoticed.
- **Why it matters**: this is the sibling shape of the coalesce-pass
  quadratic the binary-search veto query cured — position searches by
  identity inside a per-candidate loop. The fix is mechanical because the
  discovery walk already knows each producer's index when it finds it.
- **Cure**: record `(list, index)` when a producer/loop/if-node is first
  located (the discovery walk and `writerOf` already hold the lists), pass
  the position through `writePrecedesLoop` instead of re-deriving it, and
  build one `Map<IrInstr, number>` per candidate list for the reader-law
  walks. Guard: one cadence shape in `scaling.test.ts` with a wide
  fill/copy field (hundreds of small loops in one function) so the gates
  join the pinned set.

### 1.3 — linkplan's O(n^2) dedup over callee/segment/table lists — P2

- **Where**: `packages/compiler/src/wasm/emit/linkplan.ts:122`
  (`!tableInternals.includes(idx)` while the table is built), `:165`
  (per indirect call: every table slot checked against `callees` with
  `includes`), `:171` (`segRefs.includes(seg)` per segment ref), and the
  final merge near `:180` (`row.callees.includes(c)`).
- **What**: library builds assemble each function's callee/segment lists
  with array-`includes` dedup. A function with I indirect calls pays
  O(I x T x C) where T is the funcref table's internal count and C the
  growing callee list — an indirect-call-heavy library body (a dispatch
  closure over a wide vtable) turns the link-record build into the compile's
  third phase. Bounded to `buildLinkPlan`'s library path, which is why the
  everyday corpus never shows it.
- **Why it matters**: the link plan is exactly the surface the linking work
  keeps growing (doors, slices, pruning); its cost law should stay linear
  before more legs ride it.
- **Cure**: keep a `Set<number>` beside each list (or dedup once at the
  end). Trivial diff; the record's bytes cannot move because the arrays'
  push order is unchanged — pin with the existing link-record golden tests.

### 1.4 — the TS-side per-join Set allocations in the RC pass — P3 (allocation-shaped, listed here for the walk, ranked in 2.3)

`rc.ts`'s join merges (`mergeStates` at `packages/compiler/src/rc.ts:415`
and the inline twins at `:2792`, `:2819`, `:2902`) build
`new Set([...a.keys(), ...b.keys()])` at every branch merge — two spread
arrays plus a Set per join. On the 20,000-arm match shape that is one
Set + two arrays per arm. See finding 2.3 for the lever and cure.

## 2. Memory levers (new since mem-survey / mem-levers)

The prior notes' subject was the WASM runtime's allocator; everything below
is host-side (TypeScript), which they did not cover, plus one allocator-side
trim the earlier REFUSED verdicts did not name.

### 2.1 — two module-level Map caches keyed by per-compile Defs never evict — P1

- **Where**: `packages/compiler/src/types.ts:593`
  (`inlineEnumMembersCache: Map<EnumDef, ValueStructMember[]>`) and
  `packages/compiler/src/types.ts:1158`
  (`valueMembersCache: Map<StructDef, ValueStructMember[]>`); used by
  `inlineEnumMembers` / `valueStructMembers`, whose callers are the hot
  layout paths (`canonical.ts:194/:589`, `checker/int-literals.ts:157`,
  `lower/binary.ts`, the emitter's group shapes).
- **What**: both caches are `Map`s keyed by object identity on
  `EnumDef`/`StructDef` objects the checker allocates fresh per compile,
  with no clearing anywhere (grep: only `.get`/`.set` sites exist). Every
  compile — every keystroke analysis in the LSP, every playground compile,
  every worker run — permanently retains every struct and enum declaration
  it laid out, plus the type graph each def's members reference. The
  per-entry cost is small; the shape is unbounded, process-lifetime growth
  that no per-document retention accounting sees (the LSP prune work
  measured exclusive per-document memory — a module-level strong ref is
  neither per-document nor pruned, and it silently claws back the ~29
  percent retention win that work landed).
- **Why it matters**: the memo's own law ("a def's layout is fixed once
  laid out, so the memo never goes stale") is per-def; nothing needs the
  cache to outlive the def.
- **Cure**: switch both to `WeakMap` (the keys are objects; the in-progress
  `[]` marker law carries over unchanged), or hang them off the checker
  context. Guard: a pin asserting `valueMembersCache`'s visible size does
  not grow across two compiles of the same source in one process, and the
  existing layout goldens prove the answers did not move.

### 2.2 — the incremental session's reuse cache accumulates orphaned entries across renames — P3

- **Where**: `packages/compiler/src/incremental.ts:1599`
  (`FunctionReuseCache.entries: Map<string, RecordedUnit>`, keyed by
  mangled function name; invalidated wholesale only when the options key
  moves).
- **What**: a watch session that renames or deletes functions leaves the
  old mangled names' recorded units in the map forever — each entry holds
  the lowered unit. Over a long watch of a refactor-heavy file the cache
  drifts upward even though the project's live function count is flat.
- **Why it matters**: small in bytes, but it is the one host-side structure
  whose steady state is "every function that ever existed in the session"
  instead of "every live function", and the session is precisely where a
  developer sits for hours.
- **Cure**: at session build end, drop entries whose name is absent from
  the finished build's recorded names (the summary already lists them), or
  record entries per build generation and keep only the newest generation.
  The reuse byte-identity pins already cover correctness; add a size pin
  across a rename loop.

### 2.3 — RC join merges allocate two arrays and a Set per merge — P3

- **Where**: `packages/compiler/src/rc.ts:415` (`mergeStates`), `:2792`,
  `:2819`, `:2902` (the inline join twins: `new Set<number>([...a.keys(),
  ...b.keys()])`).
- **What**: every branch join in the RC dataflow pays three allocations to
  iterate a union it could walk with zero. The 20,000-arm match (the soak
  tier's own shape) runs one merge per arm; the RC pass is a measured chunk
  of the compile, and these allocations are pure garbage.
- **Cure**: iterate `a` then `b`, skipping keys already written into the
  merged map (`merged.has(key)`), or keep a small `seen` Set only when the
  maps are large. Same answers by construction (the merge is a union);
  pin with the existing RC goldens plus the scale tier's nested-scope shape.

### 2.4 — the checker's inference walk spreads binding keys per argument — P3

- **Where**: `packages/compiler/src/checker/mono.ts:1126`, `:1149`,
  `:1172` — `[...bindings.keys()].some((name) => typeExprMentionsAny(te,
  [name]))` in `inferFromArg`'s FnType/Tuple/fixed-array arms.
- **What**: each generic-argument inference materializes a fresh array of
  the binding names (and `typeExprMentionsAny` takes `[name]`, another
  array per candidate) on a recursive walk over every call site's argument
  types. Bindings are small (one generic's parameters), so this is
  allocation noise, not a complexity bug — but it sits on the hottest
  inference path the checker has.
- **Cure**: iterate `bindings.keys()` directly (no spread) and give
  `typeExprMentionsAny` a single-name overload; no behavioral surface.

## 3. Dogfood gaps

The merges that already swept: the first sugar sweep made std read like the
language (Err pass-throughs to `?`, element-only index loops to for-in,
two-arm Option matches to if let, with named keeps), the json/toml machine
restructured its matches, the method-surface migrations moved free
type-first fns onto their types across std and the five libraries (audio,
csv, graphics, nn, web), and the bare-constructor law landed with its
census at zero for std and rho-libs. This section is what survives
OUTSIDE those scopes: the libraries the surface census never visited
(collections, binary, crypto, decimal, ini, xml), the examples/demo/showcase
the sugar sweep's follow-ups never finished, and the std sites whose shape
the first sweep's classifier skipped.

### 3.1 — `?`-spellable Err pass-throughs survive outside std — P2

- `packages/rho-libs/web/src/serial.rho:474-475` and the byte-identical
  twin `packages/rho-libs/web/src/midi/mod.rho:412-413`:
  `match self.read(scratch, max) { Err(e) => Err(e), Ok(n) => {...} }` —
  spells as `let n = self.read(scratch, max)?;` followed by the Ok body
  (the Err arm is a pure pass-through; the match-as-tail spelling is the
  only reason `?` was not available).
- `packages/std/src/bits.rho:482-484`:
  `match self.readBits(n, 32) { Ok(v) => Ok(v as i32), Err(e) => Err(e) }`
  — spells as `let v = self.readBits(n, 32)?; Ok(v as i32)`. The Ok arm's
  cast is why the classifier skipped it; the `?` spelling carries it fine.
- Not gaps, named keeps of the same shape the first sweep recorded:
  `packages/rho-libs/binary/src/codec.rho:520-521`, `:758-761`,
  `:766-769` (the Truncated-remap match — `?` cannot spell the remap arm),
  and `packages/std/src/fs.rho:545-551`/`:560-566` (writeFile/appendFile —
  the close must run before the write result is answered; the nested match
  is the both-results ordering law).
- **Cure**: three one-line rewrites; each file's existing oracle pins hold
  the output byte-for-byte.

### 3.2 — element-only counter loops survive in the unvisited libraries and showcase — P3 (bulk)

Verified element-only (the index carries no other duty), so for-in spells:

- `packages/rho-libs/collections/src/bitset.rho:159-162` (`count`'s
  popcount walk) and `:314-318` (`complement`'s xor walk).
- `packages/rho-libs/crypto/src/crypto.rho:587-591` (the inner-pads copy;
  `:594-598`'s xor walk over `kb[0..block)` is the same shape).
- `packages/rho-libs/xml/src/xml.rho:429-436` (the duplicate-attribute
  scan — also spells as a flagged `any`-style walk, but for-in with a
  break is the sanctioned shape).
- `examples/projects/rholex/src/rholex.rho:1416-1426` (the clip walk; only
  `chars[ci]` is read — the `off` accumulator lives outside the counter).
- `examples/sine-tone.rho:56-66` (the peak scan).
- `showcase/imgkit/tests/poster.rho:369-373` (the ring copy).

Named keeps found by the same sweep, do not migrate:
`packages/rho-libs/binary/src/io.rho:553-557` (starts at `self.pos` — a
slice walk, `byte-for`/range is its shape), `examples/video-write.rho:113`
and `showcase/logsum/src/analyze.rho:386/:410` (early-exit scans), and
`examples/slice-walks.rho` (a teaching example about index walks by design).
`demo/interop/npm-interop/third-party/pkg/caesar.rho:19` is a vendored
third-party fixture whose naivete is the point — keep, or sweep it with the
demo fixture's next regeneration and say so in its header.

### 3.3 — two-arm Option matches with an empty catch arm survive in showcase and one example — P3

- `examples/projects/rholex/src/rholex.rho:1458-1464`.
- `showcase/logsum/src/analyze.rho:183-188` and `:203-210`.
- `showcase/logsum/src/csvlog.rho:194-199` and `:222-224` (verify the
  second's arm at `:223` when migrating — both are `None => {}` tails).
- `showcase/mathpaper/render.rho:64-71`.
All flatten to `if let`. Note the irony the sweep should not copy: the
inner statement at `analyze.rho:204` already spells `if let Some(code) = ...`
— the outer match one line up is the only un-migrated layer.

### 3.4 — trailing `0` mains where main never fails — P3

Mains spelled `fn main() -> i32 { ... 0 }` whose body contains no failure
path (zero `return` statements of any kind): `examples/projects/
counter-handle/src/main.rho`, `examples/projects/async-weather/src/main.rho`,
`demo/interop/js-caller/src/main.rho`,
`demo/interop/npm-interop/third-party/consumer/src/main.rho`. The same
pattern with the trailing 0 non-load-bearing-but-present (returns live in
helpers, main itself ends `0`): `examples/projects/dyn-walk/src/main.rho`,
`examples/projects/parse-results/src/main.rho`,
`demo/interop/canvas-host/src/main.rho`. Cure: `fn main()` (unit) for the
first four; for the rest, decide per file — if main's `0` is the success
leg of a real exit law (the imgkit/mathpaper test mains with their
`return 1` legs are exactly that), the spelling is correct and stays.
Do not sweep `showcase/imgkit/tests/*.rho` or
`showcase/mathpaper/tests/pipeline_api.rho`: their trailing `0` answers a
load-bearing exit code.

### 3.5 — decimal rebuilds its i128-bound table per call, on a warm path — P2

- **Where**: `packages/rho-libs/decimal/src/decimal.rho:811-821`
  (`maxDigits()` — `chars()` plus a 39-push loop per call), callers at
  `:321`, `:724-725`, `:837`; `gtMax` (`:826-834`) calls `maxDigits()` at
  `:837`, and `fitDec` (`:715-727`) calls `gtMax` inside its drop loop —
  so one `fitDec` with a large scale rebuilds the 39-digit array dozens of
  times (once per dropped digit, twice more at the tail).
- **What**: this is the per-call table-rebuild family the aggregate-
  constant lever cured in std (`unicode`, `case`) and graphics (`hyphen`)
  — decimal never converted because the lever's sweep stopped at std's
  fence. `fitDec` normalizes every multiply/divide result, so the rebuilds
  ride the library's warm path.
- **Cure**: one module constant (`const MAX_DIGITS: Array[i32] = [...]`,
  39 literal elements — the const-expression machinery the lever landed
  accepts exactly this) and `gtMax` reads it; the existing decimal driver's
  saturation-corner lines pin the answers.

### 3.6 — six libraries never got the surface census the other five carry — P3

`packages/rho-libs/{audio,csv,graphics,nn,web}`'s modules each open with a
SURFACE CENSUS header stating what lives on the type and what stays free
(the method-surface migration's design record). The sibling libraries the
migration did not visit — `collections` (4 files), `binary` (8),
`crypto`, `decimal`, `ini`, `xml` — carry none, so the next surface change
in them has no recorded census to amend. Verified non-issue underneath:
their surfaces are already method-first (no free fn taking its own domain
type first survives in any of the six — grep clean), so the cure is
documentation only: one census header per module, in the audio/csv style,
with the builders/factories-stay-free note where applicable.

## 4. Test-coverage gaps

The suite is dense — empty-file, whitespace-only, zero-byte and
single-identity edges are pinned (`lexer-edges.test.ts`,
`nesting-limits.test.ts`, `traps.test.ts:659`), trap parity across engines
is a wasmparity class (`ok-trap`, both engines' pre-trap stdout compared),
and `docs/errors.md`'s reproducer law is mechanically enforced (every
allocated code carries a compiled reproducer or the stated reason why none
can exist — 5 of the registry's 89 codes sit in the reasoned set: the two
emit tripwires and the five language-server lint voices). What is missing
is smaller and specific:

### 4.1 — `rho test` over a directory with no test files is unpinned — P2

- **Where**: `packages/cli/src/cli.ts` (`discoverTests` at `:4932`, the
  queue assembly at `:8160-8198`) — no "no test files" message exists
  anywhere in the command (grep over the file finds none), and
  `packages/cli/test/testrun.test.mjs`'s cases (many-file discovery,
  timeout, coverage, filter, trap, wasmtime, a named single file) never
  drive an empty directory.
- **What**: the behavior is silent — zero tasks, zero verdicts, a summary
  of nothing, and (by the failed-count law) exit 0. Whether that is the
  right answer is a product decision nobody has recorded; today a typo'd
  filter or a test directory renamed away answers "all green" with no
  line saying there was nothing to run.
- **Cure**: pick the law (loud "no tests found under <root>" with exit 0
  is the common runner convention; refusing is the stricter one), state it
  in the CLI reference, and pin it with one `testrun.test.mjs` case over an
  empty directory plus one over a filter that selects nothing (the `--filter`
  empty-select path rides the same queue and deserves the same pin).

### 4.2 — `std/stream` and `std/future` have no driver in the std corpus — P3

- **Where**: the driver map over `packages/std/tests/` — every unit
  resolves to at least one `_api` driver except `stream` (imported only by
  `examples/grep.rho` and `examples/cat.rho`, exercised through the
  example pins) and `future` (imported only by
  `examples/async-timeout.rho` and `tests/std-docs/time.test.rho`).
- **What**: both units' edges (a stream read past a completed child's
  exit, a `Future` cancelled between polls, the stream's chunk-boundary
  law) are answered only where an example happens to touch them. The
  std corpus's own convention — every unit's driver calls its whole
  surface — is the thing that catches a std regression before a user does.
- **Cure**: two small drivers (`stream_api.rho`, `future_api.rho`) in the
  existing style, wired into the std test pack like the other 110; both
  units' surfaces are small enough that each driver is well under a
  hundred lines.

### 4.3 — one refusal in the unit-features suite asserts only the failure, not its message — P3

- **Where**: `packages/compiler/test/unit-features.test.ts:163-168` —
  `cfg(not(project-feature))`'s negative twin ends at
  `assert.equal(withPng.ok, false)`.
- **What**: the sibling test right above (`:151-161`) pins the exact code
  (E0205) and both message halves for the positive-cfg refusal; the
  negative twin asserts nothing but failure, so a registry renumber or a
  message rewrite that made the refusal unreadable would pass here. The
  house pattern (and the errors page's compiled-reproducer law) wants the
  exact diagnostic.
- **Cure**: one `assert.match(withPng.diagnostics[0]!.message, ...)`
  naming what the compiled-out call's refusal says — the twin's shape at
  `:157-160` is the template. (The other two candidates my first pass
  flagged — `deferred-init.test.ts:503` and `:528` — assert
  `flow.stateAt` facts rather than diagnostics; they are fine as they are.)

### 4.4 — the libraries' hostile batteries cover the binary/xml pair only through std's corpus; the map is worth one table row — P3

- **Where**: `packages/std/tests/codec_hostile.rho` imports
  `binary/codec` + `binary/io` and `xml_hostile.rho` imports `xml/xml` —
  so those two libraries DO have hostile batteries, riding the std pack.
  The remaining in-scope libraries' edge classes live in their `_api`
  drivers (`bitset_api`, `deque_api`, `lru_api`, `decimal.rho` with its
  seeded grid, `ini_api`, `crypto_vectors`) plus doc-fence pins
  (`tests/std-docs/collections.test.rho`).
- **What**: the gap is not a missing suite but an unrecorded mapping —
  nothing in the pack's own docs says which library's edges ride which
  driver, and the deque's wrap-around at capacity boundaries and the pqueue's
  duplicate-key sift order are pinned only where the doc fences happen to
  reach. A future driver rename could silently strand a library's edges.
- **Cure**: one table in `docs/libraries.md` (or the pack README) mapping
  every `@rho-libs` unit to the driver files that pin it, and — while
  writing it — one deque case over the capacity boundary (the `:229` doc
  fence prints `len capacity()`; a push-past-it round trip in
  `deque_api.rho` is the missing neighbor).

## The top 10, ranked

1. **2.1** — `types.ts`'s two module-level Def-keyed layout caches never
   evict: unbounded host-process growth that undercuts the LSP retention
   work. (P1)
2. **1.1** — LSP call-hierarchy/refactor requests walk `module.items` per
   use site when the binary-search fn index exists. (P2)
3. **3.5** — decimal rebuilds its 39-digit bound table per call inside
   `fitDec`'s drop loop; the aggregate-const lever's survivor outside std.
   (P2)
4. **4.1** — `rho test` over an empty directory is silently green and
   unpinned; a typo'd filter reads as success. (P2)
5. **1.3** — linkplan's includes-based dedup is O(n^2) on library builds
   with indirect calls. (P2)
6. **1.2** — unswitch/unroll candidate gates re-derive positions by
   identity scan; no cadence shape watches these gates. (P2)
7. **3.1** — three `?`-spellable Err pass-throughs survive outside the
   swept scopes (serial, midi readAll, bits.read). (P2)
8. **2.3** — the RC pass allocates two arrays plus a Set per branch join;
   the soak tier's own match shape pays it per arm. (P3)
9. **4.2** — `std/stream` and `std/future` are the only units without a
   driver in the std corpus. (P3)
10. **3.2 / 3.3 / 3.4** — the sugar survivors outside std and the five
    swept libraries: six element-only loops, six empty-None matches, four
    trailing-`0` mains — one mechanical sweep, the existing oracle pins
    holding every output. (P3)

Provenance: everything above was read off the worktree at master's
`7aecf06fc`; no build or test run was needed except the greps cited
inline. The measurement tools this census avoided duplicating:
`lab/notes/mem-survey.md`, `lab/notes/mem-levers.md`,
`lab/notes/suggest-quadratic.md`, `lab/notes/stdalg-census.md`, and the
constprop refutation note.
