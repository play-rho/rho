# LSP per-document retention: what one open document holds, the sharing crux, the decision

The memory survey's open item: after the intern-table landing
(`lab/results/lsp-documents.json`, -5.18%), six open documents of one
project still "retain 16.98 MB per document", and the record's verdict
names the remaining mass "the graphs themselves — per root by
construction". This note reads the actual server and compiler source,
measures what one document really retains and of what it is composed,
settles the crux the survey left open (shared objects or per-document
clones), and decides the next lever.

Probe scripts for this note ran outside the repo (a tmp fixture server
over the built `packages/lsp/dist`); every number below is reproducible
from the method in the last section.

## 1. The problem, with the numbers corrected

**Why it matters.** Twenty open documents of one project is an ordinary
IDE session — a workspace where the editor restored last session's
tabs. The analysis graphs are the only big live-memory number in the
toolchain, and worker mode clones a full graph across the thread
boundary on every keystroke, so retention and wire mass are the same
object counted twice.

**The measured basis and its correction.** The record
(`lab/results/lsp-documents.json`) pins 6 documents at 97.2 MiB
retained on a fresh real worker server, i.e. `retained_per_doc =
101875280 / 6 = 16.98 MB`. That division is the record's weak joint:
the retained number is the whole measured process's `heapUsed`,
which includes the harness's TypeScript transpiler baseline (~40 MiB),
Node and the compiled server's own module heap (~45 MiB floor on a
clean probe), and the once-per-session session mass. The true
per-document mass is the *marginal* and the *exclusive* figure:

- **Marginal slope** (open documents one at a time on one clean server,
  gc after each settle): heaps 38.9 → 82.9 MiB over six documents,
  **8.8 MiB per document** — an upper bound, inclusive of allocation
  churn the gc may not hand back.
- **Exclusive mass** (settled six-document server, then drop the graphs
  and gc): clearing `analysisMemo` 0.03 MiB, tokens/comments 0.04,
  `analysis` 5.14, `module`+`project` 29.89, the documents map 0.00 —
  **35.0 MiB over six documents = 5.9 MiB per document**.

So: **~5.9 MiB/doc exclusive, ~8.8 MiB/doc marginal** — not 17. Twenty
open documents hold ~120–180 MiB of graphs depending on the accounting
side, not ~340 MB. It remains the only big live number, and the lever
below is worth taking; but the survey's headline overstates it ~2x, and
the note corrects the record of fact accordingly. The A/B delta
(-5.18%) itself is unaffected — the baseline cancels in a paired A/B.

**A reproducibility gap in the harness.** The committed driver
(`lab/lsp-documents-ab.mjs`) writes its fixture project without a
`rho.toml`, and the LSP resolves the `std` route only through a
manifest dependency (`packages/lsp/src/manifest.ts:446-453` — no
manifest, no std scope). Re-running the committed script today produces
six publishes carrying five cannot-resolve diagnostics each and 41.7
MiB retained on **both** legs (delta 0%): the 31-file std closure does
not load, so the committed script cannot reproduce the record it
carries. The record's own fingerprint law only ever pinned the two
legs against *each other*, so a run without std passes its check
trivially. The fixture needs the manifest route restored (a
`rho.toml` declaring `std = { package = "@play-rho/std" }` plus the
`node_modules/@play-rho/std` link — the same route
`lab/common.mjs`'s `stdCompileOptions()` spells for the compile-side
harnesses) before its next leg; this note's probes use exactly that
fixture (34 modules per document, ~0.98 MB of served closure text —
the record's "~0.9 MB" confirmed).

## 2. What one open document retains — the architecture read

The survey's file layout is stale: there is no `analysis.ts` or
`documents.ts` in the tree. The document store lives in `handlers.ts`;
`analysis/` is a directory of per-query modules; the job pipeline is
`analysisJob.ts` + `analysisWorker.ts`.

**The store.** `LspServer.documents: Map<string, DocumentState>`
(`packages/lsp/src/handlers.ts:1344`; `DocumentState` at 695-698 is
`AnalysisDoc` plus uri/version). `AnalysisDoc` (`analysis/doc.ts:61-71`):
`text`, `tokens`, `comments`, `module` (the merged AST),
`analysis?: CheckResult`, `diagnostics`, `project?: ProjectTables`
(`doc.ts:39-54`: `modules: ProjectModuleInfo[]` — each carrying its
file's `source` and shifted `ast` — plus the name-keyed `functions`,
`overloads`, `consts` and the checker `ctx`). The `CheckResult` it
rides (`packages/compiler/src/checker/records.ts:759-993`) holds the
node-keyed query tables — `typeOf: Map<Expr, RhoType>` (779),
`localTypes` (781), `enumCtors` (793), `patternInfo` (795),
`builtinCalls` (816)… — plus `ctx` and `flow`. didOpen/didChange are
the only doors into the store (`handlers.ts:3107-3113, 3115-3151`);
didClose deletes the state and the memo (3211-3232).

**The job.** Every dispatch runs `runAnalysis`
(`analysisJob.ts:157-341`): the project check (`checkProject`,
`compiler/src/project.ts:518-532` — merged `module`, `modules[]`,
composite `check`), the publish split, then the query doc assembled
from the same check via the reuse path (`analysisJob.ts:282-300`), so
one keystroke pays one load and the doc's tables and the project tables
are one graph. The lowerer-only fields are dropped at the job
(`slimCheckResultForQueries`, `analysisJob.ts:411-415`, field list
367-404) — table references shared, one spread, no copies.

**The memo.** `analysisMemo: Map<string, AnalyzedSnapshot>`
(`handlers.ts:1348`, shape 709-716) holds, per document, the exact
text, the scopes key, the served-file snapshot, the published arrays,
and a second *wrapper* around the same graph: the inline path memoizes
`{ uri, version, ...result.state }` (2381) and publishes a second
spread (2391-2395); the worker path does the same (2785 vs 2795-2799).
The wrapper objects are distinct; every inner field is the same
reference (verified empirically: `text`, `tokens`, `module`,
`analysis`, `project`, `diagnostics` all `===` across the memo's and
the store's wrappers). Clearing the memo frees 0.03 MiB of six
documents. (The comment at 2880 says the memo and the store "share this
same state object" — they share the graph, not the wrapper.)

**The worker boundary.** In worker mode, the job runs on
`analysisWorker.ts`; the ok answer posts `{ published, importedGroups,
state, served }` (`analysisWorker.ts:231-239`) and **everything is a
structured-clone copy** — the revived state on the server
(`reviveAnalysisState`, `analysisJob.ts:425-433`, re-pointing only the
two class instances the clone flattens) is a fresh object graph per
message. The shared things cross deliberately: the session universe
(`analysisWorker.ts:102`, the server's mirror at `handlers.ts:1418`,
delta-posted per dispatch — `universeDelta` 2508, `fillUniverse` 2545)
keeps the closure's *text* in the worker once, and the worker's
parsed-module supply (`analysisWorker.ts:91`, the same
`createParsedModuleCache` as the inline server's `handlers.ts:1477`)
keeps the closure's pristine parses once. On arrival, the server
interns the served sources (`internServedSources`,
`handlers.ts:2883-2902`, table at 1429, bounded at
`WORKER_UNIVERSE_CAPACITY` 1024, `handlers.ts:869`) — each module's
`source` string is retained once per session. The inbound wire cost of
one settled-state clone is measured below (4.46 MB).

**Where dirtying re-enters.** A didOpen/didChange dispatches the
document's own analysis and then `reanalyzeDependentsOf(uri)`
(`handlers.ts:3112, 3150, 3178-3190`): every *other* open document
whose memo snapshot served this file re-analyzes — the snapshot law
(`snapshotMatches`, 999-1030) breaks its memo, so a K-document project
pays K re-checks per edit in a shared imported file (that is the
`onFileRechecked` count the option documents). Requests defer behind
the in-flight analysis via `handleMessageAsync` (1539) and answer from
`this.documents` (`getDocument`, 1582-1584). A secondary session mass
sits in `candidateChecks` (1357, bounded 256 at 5015-5017 and
5219-5221) — per
importer project checks for references/rename — measured separately in
`lab/results/lsp-candidatecheck.json` and out of scope here.

**The retention DAG.** For K open documents of one project:

- held once per session: the closure's source text (`servedSources`,
  interned on revival), the worker's universe text and pristine parses
  (worker isolate, not counted in the server's `heapUsed`; the parse
  cache's mass is the `lsp-parsecache-ab` record's 1.98 MB/45 entries),
  the manifest scopes, the live layer.
- held per document: the merged AST (the root's own items plus shifted
  clones of every imported unit's AST — see §3), the node-keyed
  checker tables over those nodes, the name-keyed tables and `ctx`
  (fresh per check run), tokens/comments of the root text, the publish
  arrays, and the two wrappers (store + memo). *No* object of the
  per-document graph is shared with another document's graph — except
  the interned source strings.

**Composition of one document** (identity-dedup walk over one settled
state, estimator calibrated at ~90% of the measured marginal; global
seen-set so shared objects count once under their first component):

| component | objects | map entries | est. KiB/doc | share |
| --- | --- | --- | --- | --- |
| `module` — merged AST | 83,836 | — | 5,993 | **76%** |
| `analysis` — node-keyed tables + types | 4,649 | 25,371 (`typeOf` 20,733) | 1,082 | 14% |
| `project` — module infos + source strings | 159 | — | 1,004 | 13% (≈978 KiB is the closure's text, held once per session via the intern table) |
| tokens + comments + diagnostics + wrappers | ~140 | — | ~10 | <1% |

The AST's mass is the imported closure: the root file here contributes
one item of 558 and 63 of the tokens. `ProjectModuleInfo[]` per doc is
34 modules.

## 3. The crux: shared or cloned — **cloned**

The survey asked the question; the source and the probe answer it.

**By construction (source).** The loader consumes a parsed-module cache
entry only as a *pristine* object and clones it into the run:
`loadModuleFile` validates the supply against the served text
(`compiler/src/project.ts:1023-1028`) and then span-shifts a structural
copy into composite coordinates — the root keeps its own nodes, every
imported unit enters as `shiftSpans(parsed.module, base)`
(`project.ts:1046-1053`; the recursive copy at 605-613; the supply's
never-mutated law at 330-346 and 1071-1087). The merge then *mutates*
the run's nodes in place: `mergeModules` prunes cfg arms and rewrites
`item.methods` (2754), and `rewriteModule` mangles names on the shared
items — `decl.name = ctx.mod.prefix + decl.name` (`project.ts:2014`),
the sibling sites at 1866-1904. The checker, by contrast, never writes
a source node (its only `def.name` write, `checker/async.ts:972`, is
on its own synthesized layout struct). And in worker mode the revival
is a structured clone per message regardless.

**By measurement (probe).** Over the settled six-document server:
pairwise AST identity between document 0 and documents 1–5 is **0
shared objects** (each graph = 93,541 reachable objects); `ctx` and
`functions` objects are distinct across documents; within one document
the merged module and the per-file ASTs are 93,539/93,678 the *same*
objects — one graph per document, assembled from its own clones.

**Consequence.** The record's verdict was right about the mechanism and
the survey's survey-framing was right about the prize: the win is the
graph itself. But "the graphs themselves — per root by construction"
conflates two layers. Only the *root's own nodes* are per-root by
construction (they are the document's own program). The closure's
nodes — ~97% of the AST mass by the composition — are per-document by
*accident of the pipeline*: the clone exists to shift spans into a
per-root composite frame and to give `rewriteModule` a mutable target,
and the worker boundary re-clones everything per message anyway. A
design that prunes what no query reads (§4, Option B) or shares what
never needs cloning (§4, Option C) attacks the real mass.

## 4. The options

**What the queries actually read (the lever's license).** The merged
AST's composite-span law is deliberate: imported nodes carry spans past
the root text's end "so every cursor-anchored walk (`findAstContext`,
the scope walks) only ever matches root-file nodes, while the
name-keyed tables (`typeOf`, `localTypes`, `functions`) hit for both"
(`analysis/doc.ts:80-87`). Every body read in `analysis/` is
offset-gated (`locals.ts:395-1491`, `dot-completions.ts:207-216`,
`highlights.ts:102-165` — each descends only when the cursor is inside
the span, and the cursor is always inside the root text). The name-keyed
surfaces (`functions`, `overloads`, `consts`, `fnDecls`) render
signatures from headers, never bodies (`formatFnSignature`,
`doc.ts:920-970`). So imported function *bodies* — and every table
entry keyed by an imported node — are dead weight in the retained
state, ~76% + 14% of it. The full audit of `analysis/*.ts` is slice 0
below and the option's gate.

### Option A — intern the second tier (signatures, consts, docs)

Mechanism: extend `internServedSources`' value-identity law one level
— a session table keyed `(path, mergedName)` whose `FnSignature` /
`ConstDef` objects re-point each revived state's `functions` /
`overloads` / `consts` entries after value-equality validation, exactly
the law the source strings ride today.

- K-doc retention: `R(K) ≈ F + K·(G − ε)`, ε ≈ 0.1–0.2 MiB — the
  post-prune tables are name-keyed and thin; before any prune the
  signatures ride per-run type objects, so interning the wrapper
  without the types saves the wrapper only. Measured-out as a
  standalone lever.
- Invalidation: none new — value equality against the state's own
  check result, the `servedSources` law verbatim.
- Worker boundary: server-side re-pointing after revival; wire
  unchanged.
- Cross-document staleness: none — a moved file's fresh values miss and
  re-intern.
- Size: **S** (`handlers.ts` intern table, `analysisJob.ts` revive,
  pins in the LSP suite).

### Option B — the query-surface cut, round two: prune imported bodies and foreign table entries (recommended)

Mechanism: one deterministic cut in the job, the exact shape of the
existing `slimCheckResultForQueries`: after the publish assembly and
before the state is returned/posted (`analysisJob.ts:324-332`), walk
the merged AST and each imported `ProjectModuleInfo.ast`; for every
item whose span sits past the root text's end (the composite-span law
makes this test exact: `span.start >= rootText.length`), cut `body`
(`FnDecl`/`ExternDecl`/trait and impl methods), `init` (`ConstDecl`);
then drop every node-keyed table entry whose key's span sits past the
root text's end (`typeOf`, `localTypes`, `enumCtors`, `patternInfo`,
`builtinCalls`, … — the name-keyed maps and `fnDecls` stay: their
values are the header-only declarations the signatures render from).

- Measured (prune simulation on the six-document server, cut applied to
  the live states, gc'd): **568 bodies and 24,002 foreign table
  entries per document; `typeOf` 20,733 → 43 entries; settled six-doc
  heap 82.8 → 39.5–39.9 MiB (-52%); one state's serialized wire mass
  4.46 MB → 1.79 MB (-60%)**; post-prune composition ≈ 1.4 MiB/doc
  (AST 1.12 + tables 0.29 + wrappers), of which the only large residue
  is the once-per-session source text. Exclusive per-doc mass drops
  ~5.9 → ~1.4 MiB/doc (~76%). (The prune releases 7.2 MiB/doc measured
  against the ladder's 5.8 exclusive — the two mutation sequences page-
  account differently; both bounds quoted, the settled-heap delta is
  the honest headline.)
- K-doc retention: `R(K) ≈ F + K·1.4 MiB + shared(~2 MiB)` —
  twenty documents ≈ **~75 MiB** where today they hold ~165.
- Invalidation: **none changes.** The cut is per-analysis and
  deterministic; every edit re-runs the job from text (no cross-run AST
  reuse exists to break — the parse cache feeds parses, and each run
  clones). The memo rides the pruned state like it rides today's slim
  result. There is no shared-object generation to stamp, no delta to
  replay, no staleness window: cross-document staleness risk is zero by
  construction.
- Worker boundary: **improves both directions** — the inbound clone per
  keystroke falls with the state (-60% measured), and with it the
  open-to-settled wall (the same lever the slim landing moved to
  0.721x). The outbound universe delta is untouched.
- Risk: one query that reads an imported body answers from a cut graph.
  The audit list: every `analysis/*.ts` body read is offset-gated
  (§4's license); the surfaces that render imported symbols read
  headers (`functions`/`fnDecls` — kept); project-wide walks
  (references, rename, visibility index, auto-import) run their own
  candidate checks / walk headers, not this document's graph. Slice 0
  turns that list into a corpus pin before any cut lands.
- Size: **M** (`analysisJob.ts` + possibly a small `analysis/prune.ts`;
  the audit pins; no compiler change, no handler change).

### Option C — one shared closure graph per project (generation-stamped)

Mechanism: the loader stops cloning per run. Imported units enter from
a session-shared immutable parse+rewrite cache keyed
`(path, text, target, features, module-name assignment)`; spans stay
file-local and consumers map through `ProjectModuleInfo.base` (the
field already exists, `project.ts:429`); `rewriteModule` becomes
non-mutating (mangled names computed, not written); the per-root check
keys its tables on the shared nodes (safe — the checker never writes a
source node). Each root's graph becomes its own items plus references
into the one closure graph; a closure file's edit builds the next
generation lazily and the roots re-key onto it (today
`reanalyzeDependentsOf` already re-checks every dependent, so the
invalidation *work* does not get worse — only its bookkeeping).

- K-doc retention: `R(K) ≈ F + K·(root graph ≈ 0.2 MiB + per-root
  tables) + 1·closure graph` — twenty documents ≈ ~55 MiB, the floor of
  the family, and it keeps bodies (the one capability Option B gives
  up).
- Invalidation: generation-stamped shared graph per closure state; each
  document pins the generation its state was built from; a moved file
  advances the generation and every dependent re-keys. The memo
  snapshot law extends with the generation stamp.
- Worker boundary: **does not improve by itself** — the per-root state
  still crosses postMessage per keystroke, and a structured clone walks
  the shared nodes into per-message copies again, so the wire and the
  wall stay at today's shape unless Option B's cut rides along or the
  queries move into the worker (an async query RPC — a server
  architecture change of its own).
- Cross-document staleness: real and the option's core risk — a
  generation bug answers one document from a stale closure with no
  diagnostic; the memo law's snapshot revalidation must grow a
  generation dimension that is airtight.
- Size: **L** — `compiler/src/project.ts` (loader, merge, rewrite),
  the checker's no-mutation guarantee audited and pinned, every
  composite-span consumer in `analysis/*.ts` re-pointed through
  `base`, the revival/re-keying or query-RPC design, the generation
  machinery in `handlers.ts`.

### Option D — worker-resident graphs, queries as RPC

The rust-analyzer shape: the graphs live once in the worker, the server
keeps projections, queries go async into the worker. Strictly larger
than Option C (it subsumes it) and it changes every request's latency
shape; noted to bound the space, not pursued.

## 5. Decision

| | A: tier-2 intern | **B: prune bodies + foreign entries** | C: shared closure graph | D: worker-resident |
| --- | --- | --- | --- | --- |
| 20-doc graphs | ~165 → ~160 MiB | **→ ~75 MiB** | → ~55 MiB | → ~55 MiB |
| wire per keystroke | unchanged | **-60%** | unchanged alone | new protocol |
| wall | unchanged | **improves** | unchanged alone | request latency reshaped |
| invalidation semantics | unchanged | **unchanged (per-analysis cut)** | generation-stamped | generation-stamped + RPC |
| staleness risk | none (value-equality law) | **none (nothing shared)** | cross-document, needs airtight generations | same as C |
| compiler touched | no | **no** | yes (loader/merge/rewrite) | yes + worker protocol |
| size | S | **M** | L | L+ |

**Decision: Option B, with A's intern as an optional rider slice and C
as the named residual gap.** The reasons, in order of weight:

1. **B captures ~3/4 of C's win at a fraction of C's risk.** The
   per-document mass is dominated by imported bodies and foreign-keyed
   table entries that no query reads; cutting them is deterministic,
   per-analysis, and touches neither the compiler nor the invalidation
   law.
2. **B is the only option that also pays the wire and the wall.** The
   worker boundary re-clones whatever the state holds on every
   keystroke; C's sharing cannot reach the wire without B's cut or a
   query-RPC redesign, so C alone buys memory and leaves the 4.5 MB
   per-keystroke clone in place.
3. **B's staleness surface is exactly zero**, C's is the design's
   center of gravity.
4. The measured residual after B (~1.4 MiB/doc) is precisely C's prize
   stated honestly: root graphs + name-keyed tables + the once-shared
   sources. If a session shape still asks for more after B, C stands on
   top of a much smaller per-root state — and B's audit pins are the
   evidence base C's query re-pointing would need anyway.

The tradeoffs accepted: imported-function bodies leave the retained
graph (go-to-def lands on the declaration's header span and an editor
that opens the imported file gets its own full analysis — the honest
scope, not a defect); ~0.5 MiB/doc of header-shaped AST stays per
document that C would share; and the audit gate (slice 0) is the
option's real cost — a missed reader would answer from a pruned graph, so
the pin corpus is open work that must land before the pruning does.

### The measurement plan that validates B

Extend the `lsp-documents` method; the record's fields stay, the
fixture gains the manifest route, and three fields join:

1. **Fixture fix**: the tmp project writes `rho.toml` declaring
   `std = { package = "@play-rho/std", version = "^0.1.0" }` and links
   `node_modules/@play-rho/std` → the repo's `packages/std` (the
   manifest walk's npm spelling, `manifest.ts:289-311`). The
   fingerprint check gains a positive gate: zero cannot-resolve
   diagnostics per document (today's committed fixture fails this —
   §1).
2. **Composition fields** per leg: the drop-ladder exclusive mass per
   document (memo / tokens / analysis / module+project / wrappers),
   and one state's `v8.serialize` byte length (the wire clone).
3. **The B legs**: old = pre-prune dist, new = post-prune dist, over
   the interleaved-rounds method as committed, plus the query-corpus
   fingerprint (slice 0's pin) running hover / completion /
   documentSymbol / signature-help / documentHighlight per cursor
   against both legs and demanding byte-equal answers. Published
   diagnostics equality stays the record's existing gate.

Expected on the record's own numbers: retained per doc ~17 → ~4
(reported per the corrected marginal/exclusive basis), wire ~4.5 →
~1.8 MB, the wall ratio improving below the 0.721x the slim landing
recorded.

## 6. Migration path (each slice green and reversible)

1. **Slice 0 — the audit corpus (tests only).** A query-answer corpus
   pin over an open document importing the 31-file closure: hover on
   imported fns/structs/enums/consts, module-member completion,
   document symbols, signature help, highlight, go-to-def — recorded
   byte-for-byte, asserted on the unpruned tree first. Green on master;
   removing it changes nothing else.
2. **Slice 1 — the prune, one function one call site.**
   `pruneStateForQueries(state, rootTextLength)` beside
   `slimCheckResultForQueries` in `analysisJob.ts`, called at the end
   of `runAnalysis` (after the publish assembly, before the state
   returns — inline and worker paths share it, one behavior one home).
   Bodies cut, foreign entries dropped, name-keyed maps and `fnDecls`
   kept whole. Slice 0's corpus must stay byte-equal; the LSP suite
   green; revert = delete the call. (`rho fmt`/prettier and the other
   tools never touch this path.)
3. **Slice 2 — the rider intern (optional, separate commit).** The
   tier-2 value-intern table of Option A, riding the same revival
   point as `internServedSources`. Revert = delete the table.
4. **Slice 3 — the record retaken.** `lab/lsp-documents-ab.mjs` with
   the fixed fixture and the new fields, `lab/results/lsp-documents.json`
   refreshed on the post-prune tree, the walls-ledger row for the
   paired wall ratio.

Slice 1 does not wait on slice 2; slice 3 lands last and is the only
step that touches `lab/results/`.

## Corrections of fact this note records

- "6 open documents … retain 16.98 MB per document" (the record's
  per-doc division): the true per-document mass is **~5.9 MiB
  exclusive / ~8.8 MiB marginal**; the record's number divides the
  whole process heap (TypeScript baseline ~40 MiB, server floor ~45
  MiB, session mass) across six documents. 20 documents ≈ 120–180 MiB,
  not 340 MB. The A/B delta stands.
- The committed `lab/lsp-documents-ab.mjs` cannot reproduce its own
  record's fixture: no manifest in the tmp project, so the std closure
  does not resolve (verified today: 5 cannot-resolve diagnostics per
  document, both legs 41.7 MiB, delta 0%). The fingerprint law only
  pins legs against each other, so the gap passed silently. §5's plan
  adds the positive gate.
- The document store is `handlers.ts` (`documents` at 1344), not
  `analysis.ts`/`documents.ts` — the survey's file names do not exist
  in the tree.
- "The memo and the document store share this same state object"
  (`handlers.ts:2880-2881`): they share the graph; the wrappers are
  distinct objects (the comment's *effect* holds — one intern pass
  serves both — because the inner fields are the same references).
- The architecture already shares everything shareable below the
  graph: served sources (intern table), worker universe text, pristine
  parses. What remains per document is the graph itself — and ~90% of
  that graph is mass no query reads.
