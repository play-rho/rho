# Incremental compilation — the design

The acceptance goal is a 2-second edit-recompile cycle for the rho
self-build. The cold roads cannot reach it: the sequential law
(`driver/lib.rho`'s `build_native_os`, line 4658) measures ~391s on
the self tree, and the fork-parallel lower (`par.rho`'s
`build_native_os_par`, line 144; the PARK:K waves) lands ~223s wall
at PARK:4 over ~2350 lower items. Both roads are bounded below by
"lower every fn" — the only registered path under 2s is to not lower
what did not change. The incremental road is a CACHE over the
existing pipeline under one non-negotiable constraint inherited
whole: **the byte law** — an incremental build must produce bytes
identical to a cold build of the same tree (PARK:K == PARK:0 == INC,
proven by pair compares). Three landed laws carry the design:

- **THE COMPLETION LAW** (`ir/lay.rho:1111-1129`, the enum half at
  `1471-1504`): `assign_layouts`/`assign_es` pre-register every
  generic instance from `ck.ginsts` before any fn lowers; the lazy
  first-use surface left is closure boxes, slice elems, cmp plans,
  enum-row leftovers.
- **THE WARM-ORDER LAW** (the symmetric warm, `par.rho:819-1007`):
  both roads of a byte-law pair run the SAME wave-0 warm pass and
  replay its four delta streams (WDelta/SDelta/CDelta/EDelta) in
  (ordinal, encounter) order, so every fn lowers against IDENTICAL
  tables in the SAME order. A fn's IR is a function of those tables.
- **THE CHILD-ID REMAP LAW** (`par.rho:417-807`): worker fragments
  carry worker-LOCAL registry ids; the parent replays the deltas
  key-idempotently (first encounter owns the global id) and rewrites
  every `WalkStamp`/`WalkStampId`/`WalkStampReg`/`EqStep`/`HashStep`
  id local→global through the record's own pairs.

The per-record channel this design caches is ALREADY BUILT:
`par_w1_worker` (`par.rho:2164-2356`) writes one self-delimiting
record per item — tag 1 = the fn's post-pipeline serialized IR
(`ser_irfn` through `ir.default_pipeline()` = fold/tco/concat/
escape, `ir/lib.rho:79`), tags 4/5/6/7 = the four delta segments in
encounter order with their `local_id`s, tag 3 = the trailer — to
`build/parw1_<k>_<pid>_<ord>` (~1-5KB each). The cache is this
record, content-addressed and persisted.

## 1. The cache unit and the key

**THE ITEM LAW.** The unit is the par_item (`par.rho:2076-2147`):
one plain fn or method per module in graph order, then the prelude's
plain fns, then one item per `ck.ginsts` instance. The ordinal is
per-build; the cache IDENTITY is the name — `m.path + "." +
ir_fn_name(...)` — never the ordinal (an inserted fn shifts every
later ordinal; names do not move).

**THE STATE-IN-KEY LAW.** The key is a digest of: (1) the fn's
source text (for a ginst item, the instance key `layout_key + "$" +
args_key`); (2) the module's use/reexport closure digest (`modsys`'s
`Module.closure`, hashed file by file — an edit to ANY file in the
closure changes the types the fn may resolve); (3) the compiler's
own version tag (a `pub const` in `driver/lib.rho` bumped at every
landing; see §4 for the drift backstop); (4) the road (arch × mac ×
`cn.road` 1/2/3 — the native facts table folds per seat,
`par.rho:161-167`); and (5) **the registry-table state the fn was
lowered against** — the warm-table digest.

Why (5) is mandatory — the fifth law's own proof: the lazy registries
feed back into lowering behavior. A fn's IR embeds registry ids
assigned by first-use order (the stamp ops), and its SHAPE depends
on table state — the bisect's verdict (session 95's eleven
checker-re-entry fns: `check_impl_decl` 28 vs 307) was that a
pre-seated cmp plan makes the lower emit an `EqStep` where a cold
table emits a different op of the same count. Identical source
against different warm states produces different bytes; a
source-only key is unsound. Under the symmetric warm the state is a
GRAPH-level function (every key seated before fn 0 lowers), so the
warm digest is taken once per build, not per item.

## 2. The replay problem

Incremental hits skip lowering, but the registries still need their
identical final tables — the tail (walker/eq/hash synth, the bss
slots) reads `ls.walkers`/`ls.cmp_plans`/`es` whole.

**THE DELTA-REPLAY LAW.** The deltas ARE the table: each cached
record carries its item's four delta segments in encounter order;
replaying them in ordinal order (the exact loops at
`par.rho:439-807`, keyed idempotent, first encounter owning the id)
rebuilds the final tables without lowering anything. A miss lowers
through `lower_fn_all_t2_w` (`ir/lower.rho:414`) — which logs the
same deltas — so hits and misses replay through one code path. The
warm pass is replaced the same way: replay cached deltas instead of
warm-lowering every item (the warm wave's cost is a second full
lower; under the cache it is a table rebuild).

**THE ID-DRIFT HAZARD.** Registry ids are sequence numbers in
first-encounter order over the ordinal walk. A changed fn that
introduces a NEW registry key at ordinal K (a new closure-box
walker, a new cmp key) shifts the id of every key first-encountered
after K — every later cached fragment's embedded stamps go stale.
The resolution is **THE REBASE**, the child-id remap law generalized
from worker-local to record-local: a cached fragment never stores
raw global ids. Its own registrations ride the delta segments as
`local_id`s (the wave-1 format verbatim); its INHERITED references —
ids the item READ without registering (seated by an earlier ordinal
or the completion law) — gain one new record segment (tag 8: the
inheritance list, stamp-site → registry key). At replay every stamp
resolves key→current-id through the live table; the remap walk at
`par.rho:706-790` already does this shape of pass per record — it
grows the inherited-id arm. A dangling inherited key (the earlier
item that seated it changed and no longer registers it) refuses
loudly and the item re-lowers.

Two honest caveats. First, rebase heals id drift, never shape drift
— a fragment's SHAPE is valid only if the keys IT touches were
seated the same way, which the warm digest in the key guards.
Second, the conservative pre-rebase fallback (I-3's first form): if
the warm KEY SET changed beyond the edited item's own keys, every
later item misses and re-lowers — correct, slower, and the gate
always prefers a miss to an unsound hit (**THE MISS-BY-DEFAULT
LAW**).

## 3. Invalidation granularity

Four classes, cheapest detection first:

- **Single-fn body edit, registry surface unchanged** (the common
  loop): one key misses; the item re-lowers (~113ms, the measured
  265.4s/2347); all other items hit and rebase. No cascade.
- **A new registry key** (new closure shape, compared type, slice
  elem): the warm digest changes. Items TOUCHING the new key miss
  (their touched-keys list, cached in the manifest, says who); the
  rest hit with rebased ids. Before tag-8 lands, this class degrades
  to tail-miss (§2's fallback).
- **Checker-level change — a new ginst in `ck.ginsts`**: the
  completion law seats it inside `assign_layouts`' deterministic
  walk, shifting walker-table ids mid-prefix. Conservative gate: ANY
  ginst-set change → full re-lower (the measured ginst set is small;
  `assign_layouts`/`assign_es` re-run cheaply every build — the gate
  is one digest compare). I-3's rebase can narrow this later — a new
  ginst adds a layout no existing fn touches, so shapes stay valid
  and only ids rebind — but only after the pair discipline proves
  rebase on the simpler classes.
- **Compiler-self change**: the version tag refuses the whole cache
  in one compare. A new type/method/static additionally folds the
  statics digest into the key (the statics rewrite embeds absolute
  `GCELL_BASE` band offsets, `par.rho:1145-1174`) and the synth
  caches key on the final table digest (§5).

## 4. Storage: the manifest, the store, and trust

**The manifest** (`build/inc/manifest`, rewritten atomically on each
mint): schema tag; compiler version tag; road; the warm digest; the
final table digest; one row per item — name key, source digest,
closure digest, record path, record checksum (FNV — the `k.fnv_*`
seats exist), post-pipeline IR digest (the isel-fragment key, §5),
the `CalleeSig` row, the literal-list digest, the touched-keys list.
**The store**: the parw1 record format verbatim, one file per item
at `build/inc/rec_<key>` — the per-record-file memory law (the
parent rides <3MB under the 2GiB window ceiling; whole-stream reads
died at ordinal 416) carries over unchanged; the decode side is
`par_wave1`'s reader reused. `make clean` already preserves
`build/ring` under "the cache law" (gate.sh:644); `build/inc` joins
it. Unreferenced records sweep at mint. **The store-directory
law** (session 104): the mint owns its root — both road gates
(the fork wave's and the seq road's) mkdir `build/inc` right
after the seat probe, one syscall per build, EEXIST the
non-error, all-soft the writes' own law (the Makefile's
`mkdir -p build/inc` was compensating; a tree built without make
minted into a missing root and the store stayed dead). The
native-seat proof is inc-pair's fresh-root column: both roots
wiped whole, no harness mkdir, the child mints anyway and the
second build hits every cache whole.

**Trust.** Determinism is a PROVEN property, not an assumption: gate
leg 2f builds the canary seed twice through the self compiler and
byte-compares against the pinned `tests/canary/seed.self.wasm`.
Exploit it three ways: (1) record checksums catch bit rot; (2) the
warm/table digests catch logical drift (a hit across a state change
is impossible by construction of the key); (3) the byte law closes
the loop — every gate run adds an incremental-vs-cold pair on a
fixture (the PARK-pair harness, one more column), so a cache bug is
a red gate, not a silent miscompile. The version tag's drift risk (a
forgotten bump) is backstopped by the ring: the parked-child
divergence check (gate leg 15) fires on any compiler change that
moved cold bytes.

## 5. The honest arithmetic — what 2s requires

The measured sequential split (session 93's timestamped phases, the
self tree): load+check ~2s; LOWER 265.4s (68%); rewrites+rc 23.8s
(6%); isel+write ~100s (26%). Per item: lower ≈ 113ms. An edit cycle
caching ONLY the lower costs: check (~0.4s boot seat; ~2s measured
self seat) + delta replay (<1s — the parent already replays the
whole delta set inside the par wall's frame) + 1 lower (0.1s) +
**rewrites 23.8s + isel+write ~100s** ≈ **~126s**. The tail is the
build. Each tail phase gains a per-fn (or table-keyed) cache:

- **REWRITES** (`native_lower_rc`, `native_rewrite_statics`,
  `native_fixup_calls` — per-fn loops over `funcs`): cache the
  POST-REWRITE IR per item; the cross-fn inputs are cheap to digest
  (the `CalleeSig` table from cached sig rows, the statics band).
  The mac print rewrite's `pstrs` ride the literal-list digest.
- **SYNTH** (walkers/eq/hash/tramps): pure functions of the replayed
  tables — cache the synthesized fn list keyed by the final table
  digest; a no-table-change edit costs nothing.
- **REACHABILITY**: cache per-fn edge lists (Call/FnRef/CloRef
  targets, tiny); the BFS then walks ~2350 name lists, milliseconds.
- **ISEL**: the per-fn fragment concept EXISTS — wave-2's
  `par_w2_worker` isels strided fns into private Asms through
  `isel_par_one_arm64`, and `asm_frag_merge` reassembles in ordinal
  order (the Asm fragment codec, `backends/native/parasm.rho`).
  Cache the Asm fragment per fn keyed by (post-rewrite IR digest,
  rt-table digest, pool base, gcells/gseed); the merge + head/tail +
  entry stub + macho writer stay live and linear.
- **POOL**: `native_lower_pool` seats literals in first-use order
  over the REACHED list with dedup (a literal sharing a print string
  seats on the same bytes, driver/lib.rho:4183+) — offsets shift when
  ANY earlier fn's literals change. Honest proposal: do NOT
  partition yet. Keep the one-pool law; cache per-fn literal lists
  so assembly and the per-fn `BufLit`→Const patching are linear
  scans; measure. If patching pins hot, THEN land **THE
  SEGMENTED-POOL LAW** (per-fn segments at fn-keyed bases, dedup
  within segment) as its own cut — it changes cold bytes and re-proves
  the pair discipline from scratch; not smuggled in here.

The floor with the tail cached: ~0.4s check (boot seat) + ~0.5-1.0s
(replay + decode of ~2350 records, ~5-10MB, + the rebase walk) +
0.1s lower + 0.1s isel + linear write ≈ **1.2-2s on the boot seat**.
The self seat's ~2s measured load+check is the residual wall — a
check-side cache is the named follow-on arc, out of scope here. The
par lane is mac-seat-only today (the park knob's own law,
par.rho:143); the incremental lane inherits that seat — the dev
edit loop.

## 6. The staged landing plan

Four cuts, smallest first, each independently green or red under the
byte-law pair discipline:

- **I-1 — THE MINT (write-only, inert).** The par build writes
  content-addressed records + the manifest beside its normal
  artifact; no reads. The record grows the tag-8 inheritance segment
  (inert until I-3). Proof: the mint build's own PARK:4 == PARK:0
  pair unchanged; a record round-trip battery row (battery_irser's
  form). Risk: nil — the artifact path is untouched.
- **I-2 — THE TABLE REPLAY (warm-from-cache).** The warm pass
  replays cached deltas instead of warm-lowering; the real lower
  still runs full. Proof: the rebuilt warm tables' digest == the
  warm-lowered tables' digest, and the PARK pair stays byte-exact —
  the replay law isolated before any fragment is trusted.
- **I-3 — THE LOWER SKIP (fragments + rebase).** Hits decode their
  cached IR and rebase through tag-4/5/6/7 local ids (the existing
  remap) — first WITHOUT tag-8 (warm-key-set changes degrade to the
  tail-miss fallback), then WITH tag-8, narrowing §3's class two and
  the ginst gate. Proof ladder: fixtures 96/97/98/100/101 incremental ==
  cold byte-for-byte, then the self tree, then the single-fn-edit
  harness (a real body tweak on a fixture — the canary's shape) as a
  standing gate row. **Cut 1 LANDED 2026-10-28 (session 97)**: the
  record gate reads the manifest + records on the fork-capable seat,
  decodes hits through `inc_rec_scan`, and verifies them with
  `inc_inh_check` — the tag-8 inheritance list re-zipped against the
  fragment site by site (every inherited id resolved through the live
  tables; every worker-local id covered by the record's own deltas).
  The skip mask rides the wave (an all-hit build forks nothing); rows
  carry into the re-mint. The landing also fixed I-1's own soundness
  hole, found by the edit column: **THE EXTENT LAW** — a decl's span
  is its head token only, so the source digest hashed two constant
  bytes and no body edit could ever miss; the digest now covers the
  decl's whole extent (to the next sibling declaration's head). The
  self-tree tail of the ladder closed at tree scale (session 97's
  pair: cold 229s / mint-hit 142s bytes-identical / full-hit 84s /
  single-fn edit 2489-of-2490 — exactly the edited item).
  **Cut 2a LANDED 2026-10-29 (session 98) — THE STATE KEY'S OWN
  THREE HOLES, found by probing cut 1's gate with cross-module
  edits and fixed as one law**: the per-item key's table-state
  component was a KEY-SET digest (registry key strings + enum
  rows), and layout keys are NOMINAL (`home.path + "." + name`) —
  so an edit in a used module that keeps every key set held
  served stale fragments whole. Three proven classes: a struct
  field-ORDER edit (offsets move, no fn's source text changes —
  the sdig is fn-extent-blind to struct decls — the artifact
  CRASHED at the release walk, SIGSEGV rc 139); a CONST value edit
  (the caller folds the old value — the probe printed 6 for 7);
  a CALLEE SIGNATURE edit (the caller's call lanes ride the old
  ABI — the probe hit 21 of 22 with the stale caller). THE FIX,
  two folds under one `inc_state_digest`: (1) THE
  CONTENT-ADDRESSING LAW — the tables digest folds every layout
  ENTRY's offs/ftys/size, every walker's content + walk acts +
  drop-hook name, each cmp key's PLAN, the slice-elem rendered
  keys, the enum rows (all at sites that see the symmetric warm's
  one construction, so mint and hit fold identical bytes); (2)
  THE INTERFACE DIGEST — every fn and impl method's owner + name
  + rendered signature (`render(fn_type_of)` — bodies never ride,
  so an fn-body edit stays the one-item miss), each impl's trait
  path + target + targs, and every other decl's EXTENT TEXT
  (consts carry their initializer, uses their binding list;
  structs/enums ride redundant with the tables content). The
  store misses whole on any of these edits (conservative, sound);
  inc-pair grows the three standing interface columns
  (shape/const/sig under tests/inc/). Cut 2 (the tag-8 REBASE,
  narrowing class two and the ginst gate) remains open — the
  state key is now SOUND at whole-store granularity, and the
  rebase's per-item narrowing can build on it.
  **Cut 2b LANDED 2026-10-29 (session 98) — THE PER-ITEM STATE
  PINS + THE REBASE**: cut 2a's interface fold, examined cold,
  regressed the ADDITION classes — any new fn, struct or enum
  ANYWHERE moved the whole-global digest and missed the store
  whole (the old key-set digest kept those hits). The fix is the
  full narrowing, one design: the KEY keeps only the COARSE
  global fold (const/use/trait/static/extern extents — decls
  whose consults leave no per-item trace; a folded const has no
  IR-visible name, a trait default generates items the impl never
  wrote), and the per-item state rides the RECORD itself,
  verified against the live tables at read: tag 8's inheritance
  rows grow the mint-time CONTENT digest of the referenced
  entry, and the belt becomes key-present + content-match +
  REBASE (the site's id rewritten to the live position — ids are
  position, never identity); a new tag 9 carries the item's
  CONSULT rows — every layout and enum-row the lower read
  without registering, logged by layout_of/elayout_of into
  ls.consults (the one value threaded through every consult
  site; cleared at each item's lower entry; never rides an
  artifact) — with the entry's content digest; a new tag 10
  carries the CALLEE rows — every Call/FnRef/CloRef target's
  rendered signature through inc_cal_map (every fn, method,
  prelude fn and monomorphized clone under its ir_fn_name;
  runtime seats — k.*, ext:*, the prelude's bare helpers — mint
  an empty sig and ride the version tag). Effects: a new lazy
  registry key (class two) and a new ginst (class three) rebase
  — the untouched items hit; a struct-content edit misses only
  its consultors; a callee signature edit misses only its
  callers; an added fn/struct/enum misses nothing that did not
  touch it. Proofs: battery_inc 5/5 (the rebase matrix grows the
  heal arm — the drift verifies AND the id rewrites; a content
  drift still refuses), battery_irser 3/3 (tags 9/10 round-trip
  + rebuild byte-identical), inc-pair GREEN over the re-minted
  child with the interface columns now asserting PARTIAL hits
  (the shape edit: 20 of 22 — exactly main and mk, S's
  consultors) and a NEW addfn column (an unreached fn added to
  the used module: the store keeps its hits, the artifact's
  bytes stand — the pruner drops the dead fn), plus the
  self-tree pair re-flown at tree scale.
- **I-4 — THE TAIL (the 2s cut).** Post-rewrite IR cache, table-
  keyed synth cache, per-fn edge lists, literal lists, Asm-fragment
  cache keyed by post-rewrite IR digest; the segmented-pool law only
  if measurement demands it, as its own re-proof. Proof: the same
  incremental == cold pair on the mac seat plus the TIMING ROW — the
  edit cycle measured, acceptance < 2s on the boot seat.
  **Cut 1's spec (registered, docs-first; landed as the
  SIDECAR record) — THE REWRITES CACHE (rw_<key>)**: the
  rewrite chain (mac print rewrite → lower_rc →
  rewrite_statics → fixup_calls) is a per-fn loop over the merged
  funcs whose cross-item inputs are all pinned already — the
  callee lanes ride tag-10's sig rows, the statics band rides the
  coarse StaticDecl extents, the road is the lane's own. The
  store grows a SEPARATE sidecar record — the item's
  POST-REWRITE fns plus its per-call print-literal sequence,
  its own fnv fence; the read belt is fence-clean + fn-count
  == the fragment's count, and a refusal is NOT a miss (the
  item rides the live chain, whose miss branch re-mints the
  sidecar — self-healing) — under the record's own content
  key + a SEAT byte (the sidecar is the store's one
  seat-shaped artifact: the mac seat's post-rewrite form; the
  linux roads' chains differ and never read it); the parent's
  interleave skips a hit's fns whole, PATCHING their pool
  offsets from the re-derived pool (the literal list walks
  the rewrite's own encounter order, repeats included — the
  per-item list, probe (1)'s answer), and the synth fns keep
  rewriting live (their own table-keyed cache is a later
  cut). Probe (2) settled: the one-pool law holds (the pool
  re-derives whole from the replayed first-use order; the
  segmented-pool law stays unlanded unless measurement
  demands it). Proof: the five columns +
  self-tree pair with incremental == cold over a FULL cold road
  that rewrites whole, the harness grepping "rewrite-from-cache"
  on the hit + edit columns, plus the TIMING ROW (the rewrites'
  23.8s measured share of the 84s full-hit road).
  **Cut 2 (registered docs-first, profile-first — the hit road's
  own split: check 12s, read gate 3s, pre-isel 9s, isel+macho
  49s) — THE ASM-FRAGMENT CACHE (asm_<key>)**: the wave-2 worker
  already isels each fn to a self-contained fragment and the
  parent merges by ordinal — the fragment is a pure function of
  the fn's POST-REWRITE ser bytes, the call-target NAMESPACE's
  digest (order-sensitive: an insertion above shifts every
  callee index after it), the seat byte and the vtag (the
  worker's own signature — f, names, mac — is the proof it
  needs nothing else: pool offsets and walker ids are Consts and
  WalkStamps INSIDE the ser bytes). Key = fnv(ser_irfn(fn) ‖
  names-digest ‖ INC_VTAG ‖ seat 2); the record is the fragment
  bytes under the SHARED FENCE (extracted from cut 1's sidecar
  into fence_build/fence_scan — the store's one fence law now);
  a refusal is a silent miss (the live isel runs, the mint
  re-writes, self-healing); the workers report their hit counts
  home in the wave stream's close record and the parent prints
  "isel-from-cache (H of M fns)". Coarseness held honestly: an
  edit that moves the pruned fn ORDER misses the isel cache
  whole (the namespace digest moved) — correct, narrow later if
  measurement demands. Proof: the fence's own battery row
  (round-trip + rot at three spots + the empty body), the
  rw_rec refactor staying green, inc-pair grepping
  "isel-from-cache" on the hit column, the byte law whole, and
  the self-tree TIMING ROW (the isel+macho share measured
  before and after).
  **Cut 3 — THE EDGE LISTS (algorithmic, no cache)**: the
  reachability BFS dequeued each name by scanning the WHOLE fn
  table per dequeue (O(queue × funcs) string compares, ~6.7M at
  tree scale) with a second linear seen-scan per edge; one
  linear pass now builds the name index (first occurrence wins
  — the sig table's own by-name law) and each fn's
  Call/FnRef/CloRef edge list in inst order, and the BFS walks
  lists by map probe — the discovery order and the dynamic
  dedup preserved exactly (repeats ride the lists, the seen map
  dedups at discovery, the seat of every push unchanged). The
  belt grows its own meter ("native: reach (N fns)") for the
  next profiling pass. Proof: the byte law whole (the ordered
  list is the BFS's own product — any order drift moves every
  artifact) plus the pair suite + the TIMING ROW.
  **Cut 4 — THE ID ROWS (a soundness hole, found by the red
  probe before any tree ever hit it)**: the sidecar's fns carry
  WalkStamp/WalkStampId/WalkStampReg/EqStep/HashStep ids that
  are POSITIONS in the walker/slice-elem/cmp tables — the
  fragment's own tag-8 rebase never reaches them (the sidecar
  REPLACES the fragment), so a REACHED struct inserted early
  (a new walker registering before the riders' references)
  served stale ids through every cache: the probe (a new
  struct T + mk_t reached from the entry, inserted at the top
  of the shape fixture) rode 23 of 25 items and the artifact's
  bytes DIFFERED from the cold rebuild — the walker table
  shifted, the riders' sidecars and asm fragments did not. THE
  FIX, the tag-8 law lifted to the sidecar (schema 2): the mint
  logs one IncInh row (kind, key, content digest) for every
  id-bearing site resolved through the mint build's live
  tables; the interleave REBASES each id against the live
  tables before the literal patch (walker and plan CONTENT
  verified — a content drift refuses loudly; ids are position,
  never identity), and a row-count drift refuses the build.
  Old sidecars refuse on the schema byte — a silent miss, the
  live chain re-mints (the store self-heals). Proof: the new
  WALKER-SHIFT column (the probe as a standing harness law:
  riders keep their hits, ids re-seated, incremental == cold,
  exec clean through the new walker) plus the whole pair suite
  re-flown, and the tree-scale pair — now a standing TOOL
  (`tools/inc-tree-pair.sh`: cold INC:0 / mint / hit / noscar,
  the byte law x4, whole-ride greps, per-column wall seconds,
  the store composition, a per-column kill cap): cold 208s ==
  mint 89s == hit 27s == noscar 85s BYTES-IDENTICAL x4, every
  cache riding whole (lower 2534/2534, rewrite 2534/2534, isel
  2699/2699), the hit road 7.7x over cold and the rebase's own
  cost inside the noise (cut 3's hit was 28s).

Named risks, held honestly: the 34-byte residue class (two movz
immediates + the signature cascade, session 94's close-out) says the
mac writer still hides an order-sensitive seat — an incremental
divergence may re-find it, a feature of the harness; the check
phase's ~2s self-seat cost bounds the self-hosted loop until the
check arc; and a forgotten tag bump is made loud by the ring's
divergence leg.

## 8. THE REGISTERED NEXT CUT — I-5: the fragment-direct full hit

**CUT 4b-2 LANDED 2026-10-30 (session 103) — THE FRAGMENT-DIRECT
FLIP, gated on the warm identity**: on a WARM-DIGEST HIT the
parent never materializes the items' IR — a sidecar-hit
ordinal's read SKIP-SCANS the sidecar bodies whole
(rw_rec_scan_skip — cursor bumps over the length prefixes; the
fn count + lits + id rows ride home) and seats ROW-STUBS from
the manifest (name from the edges' fnames, the takes_box flag
from the new shape row; empty blocks), CUT 0's own law the
gate: the warm identity proves the tables the mint's own — ids
and all — so the ids baked inside the asm fragments are correct
by proof, and every EDIT road keeps today's whole decode +
rebase (an id re-seat needs the real fns). The rows grow their
per-fn discovery lists (schema 6): the SHAPE FLAGS (takes_box —
the tramp pass's target lookup) and the USED EqStep/HashStep
REGISTRY INDICES in encounter order — THE FIND the scoping
forced: the eq/hash synth passes collect their used-index sets
from the fns' insts (and rewrite them in place), so a stub item
would mint a different step set and shift the table's tail; the
rows now carry the mint's own discovery, the pre-synth CAPTURE
mints them (the manifest seat sits past the passes), and the
stub road pre-seeds the _w variants (eqsteps_w/hashsteps_w, the
tail factored one body). THE FIRST FLIGHT'S OWN FINDS, both the
same class: the WALKER pass's used-set collects WalkStamp sites
from insts (three walkers dropped at the first hit build,
k.walk.1-3 — the artifact iseled 7 fns where the mint iseled
10) — the SIDECAR ID ROWS are exactly the use sites (kind 0/1
name walkers, kind 2 names slice keys), resolved against the
live tables on the warm identity's proof (walkers_w); and the
KCARS scan (any k.* call links the kernel family) reads the
stub's row edges with the same k.-prefix test. The fdig fill's
unreached-stub branch and the rows-fill's early seating (the
tramp discovery reads rw_lnames before the manifest seat) rode
the same flight. The TRAMP road merges the live inst
scan with the rows' k.fnt$* edge names (the mint's discovery
order reproduced fn-then-edge), the stubbed targets' real
shapes riding the ON-DEMAND SIDECAR DECODE (par_scar_fns, one
item at a time); the POOL flips to native_lower_pool_rows on
stub roads (the table from the rows' lists — cut 4a's belt law
— and the live fns' BufLits patched against it,
native_pool_patch_fn one body with the on-demand replay). WAVE-2
composes every key in the PARENT (the stub fns fold the ROW
fdig — 4b-1's post-pool form; the live fns ser as the worker
would), reads the asm hits itself, forks only for misses, and
SKIPS THE BROOD WHOLE on the full-hit road; a stub MISS decodes
its sidecar on demand, REPLAYS the synth rewrites
(native_replay_stub: eq/hash Consts, the tramp FnRef, the pool
pair), and BELTS the row fdig against the replayed ser (CUT 2's
registered decode belt). The seq-fallback refusal law rides: a
fork refusal on the stub road refuses loudly (the sequential
fallback would isel stubs). The battery grows the sidecar
skip-scan row (both scans agree on the count, the ids ride, the
truncation refuses) and the replay row (every rewritten op
shape pinned). THE HONEST COST: schema 5 manifests refuse whole
(the silent re-mint) and the asm keys move once (the row fdigs
are unchanged in form; the vtag re-key carries the move).

**CUT 4b-1 LANDED 2026-10-30 (session 103) — THE FDIG FILL MOVED
PAST THE POOL PASS (schema 5)**: the w2 worker's composable key
folds the fn's ser POST-pool (BufLits already Const pairs —
`native_lower_pool` rewrites them in place), so the row's fdig
must mint the SAME FORM or the worker-side key belts of the
fragment-direct cut would fire on every literal-carrying fn.
The mint's row walk SPLITS: the edges + lits belts stay at the
wave-close seat (the lits walk needs pre-pool fns — the 4a find
itself), while the fdig fill + its warm-identity belt + the
manifest WRITE move past `native_lower_pool` — each row fn BY
NAME (the edges' fnames, first-occurrence maps over ordered and
funcs): a REACHED fn sers from ordered (post-pool, the worker's
own form), an UNREACHED fn (BFS-pruned) from funcs (untouched by
the pool, its BufLit form stands). A fresh row seats the fill
there; the belt keeps CUT 2's arming whole (warm identity only;
off-warm rows refresh). THE WRITE-SEAT LAW that rides with it:
the manifest lands only beside a whole pool pass — a
pool-refusing build mints no manifest (the cleaner law; the
final table digest still captures at the wave-close seat, the
same inputs the old write folded). Schema 4 manifests refuse
whole (silent re-mint) and every literal-carrying fn's fdig —
hence its asm key — moves: the asm store self-heals (the silent
miss, the live isel, the re-mint), the registered one-time cost.
CUT 4b-2 (the flip itself) remains: the sidecar body skip, the
row-seated stubs, the wave-2 parent-side probe with the
on-demand decode on an asm miss.

**CUT 4a LANDED 2026-10-30 (session 102) — THE POOL SEAT'S ROW
SIDE, belt-proven**: every manifest row grows its per-fn BufLit
VALUES in inst order (schema 4; `inc_lits_of`, the one-walk law
— the pool bytes are a pure function of the seed strings and
these lists in ordered order), and THE ROWS-POOL BELT runs on
every par build: `native_pool_of_lits` (the same first-use
dedup law `native_lower_pool` rides, minus the body lane
validation — the body road's own check) rebuilds the pool from
the rows' lists (item fns by name, the synth tail walked live)
and must be BYTE-IDENTICAL to the body walk — the
fragment-direct road's pool seat rides this proof. THE FIND the
belt's own first flight caught (12 bytes vs 11): the belt's
live walks ran AFTER the body pool — and `native_lower_pool`
REWRITES BufLit insts into Const pairs IN PLACE, so a post-pool
walk sees no literals at all; the belt's inputs are now built
BEFORE the body pool runs. THE LITS BELT at the manifest mint
rides UNCONDITIONALLY (the literal VALUES are id-free content —
the edges belt's own law, unlike the fdig belt's warm-identity
arming). CUT 4b's registered design (the flip itself): the
fdig fill must move PAST the pool pass (the worker's ser is
post-pool — BufLits already Const pairs — so the row's fdig
must mint the same form or the worker-side key belt fires on
every literal-carrying fn); the sidecar scan then skips BODIES
(lits + id rows whole), the parent seats stub IrFuncs from the
rows (name + sig + lits + edges + fdig), the pool builds from
the rows, and the isel workers key from the rows with the
on-demand record decode on an asm miss. THE REVIEW PASS
(session 103): the standing diff carried a STALE INC_VTAG — an
intermediate fold later edits had moved; re-keyed to the
recipe's own fold over the landing tree (tools/inc-vtag.sh)
before the discipline ran, and the manifest write's seat law
noted for CUT 4b-1: the write lands at the mint seat, still
PRE-pool — the fdig fill's move past the pool pass carries the
write with it (a pool-refusing build then mints no manifest,
the cleaner law). (2026-10-30, sessions 102-103, the pair
discipline whole)

**CUT 3 LANDED 2026-10-30 (session 102) — THE SUPERSEDED DECODE
SKIPPED (the tag-1 share of the floor, the mac road's own
waste)**: the scoping find the cut rides — on a SIDECAR-HIT
ordinal the record's tag-1 payload (the pre-rewrite fragment)
feeds NOTHING: the flatten replaces it whole with the sidecar's
own post-rewrite fns, the rewrite chain's sidecar road patches
those, and the isel consumes them — the decode into parent-side
IrFunc objects was pure waste, the ~815MB IR floor's tag-1
share. THE LAW: the sidecar read MOVES FIRST (its own fence and
scan decide the road); a sidecar hit scans the record in SKIP
MODE (inc_rec_scan's decode 0 — the tag-1 bodies are cursor
bumps over their own length prefixes, the fn COUNT rides home
for the sidecar's parallelism check, tags 4-7/8*/9/10 parse
whole — *the tag-8 inheritance belt rides the SIDECAR's own id
rows instead, the rewrite chain's live checks); a sidecar miss
— the linux roads, the noscar column, a malformed sidecar, a
count drift — decodes today's whole record, with a fallback
re-scan covering a sidecar whose fn count drifted under its own
key. The flatten accepts the deliberately-empty fragment only
beside a non-empty sidecar (a sidecar miss with no fragment
stays the worker-death error). The battery grows the skip-scan
row: the same fixture record scanned BOTH ways (fns empty, nir
equal, every other segment identical), plus the refusal seat —
a truncated body refuses in skip mode exactly as the decode
would (the length gate does the gate's own work). The floor's
remaining body after this cut: the SIDECAR decode (the
post-rewrite fns the pool/isel seats still read — the pool seat
is the next design center) and the delta streams. (2026-10-30,
session 102, the pair discipline whole)

**CUT 2 LANDED 2026-10-30 (session 102) — THE COMPOSABLE ASM KEY,
and the ser digests ride the row (consumer 2's seat)**: the
asm-fragment cache's key folds the fn's OWN ser digest first —
fnv(fdig ‖ names-digest ‖ vtag ‖ seat) where fdig = fnv(ser_irfn
bytes pre-isel-widen) — so a row-carrying fdig composes the
exact key without the IR; the ser-digest fold is what the
manifest's row now carries per fn (schema 3; older manifests
refuse whole). THE ONE-TIME COST: every standing asm fragment's
key moves — the store self-heals (a silent miss, the live isel,
the re-mint). THE FDIG BELT, armed ONLY on the warm identity
(rw_warmhit — CUT 0's own law): the ser bytes carry the live
walker/slice/cmp ids, and an edit road that re-seats them (the
walkshift shape) LEGITIMATELY moves a record-hit fn's digest —
the remap's own work, not a drift (the belt's first flight
caught exactly that, the walkshift column). On the warm-hit
road the tables are the mint's own, ids and all, and any
difference is an implementation bug — refused loudly; off it
the row REFRESHES to today's digests (the manifest rewrites
with this build's own — the self-consistency the next warm
hit's belt rides). The fragment-direct cut's future worker-side
belt: row fdig == fnv(ser) asserted on every decode. (2026-10-30,
session 102, the pair discipline whole)

**CUT 1 LANDED 2026-10-30 (session 102) — THE EDGE LISTS RIDE
THE MANIFEST, and the BFS reads them (consumer 4, the design's
center)**: every manifest row grows its ORDINAL and its per-fn
REACHABILITY EDGE LIST (schema 2 — older manifests refuse whole
and re-mint), minted at the manifest's own seat, which MOVED
past the tramp pass: the tramp rewrite is the last name-shaping
stage (FnRef(nm) becomes k.fnt$+nm and the trampolines append),
so edges minted any earlier would name a fn set the BFS never
sees. THE ONE EDGE WALK (`inc_edges_of`, irser) serves both
roads — the mint's row builder and the BFS's live scan. The BFS
is now DUAL-SOURCE: a record-hit ordinal's edges come from its
row (the rows are LOAD-BEARING — the fragment-direct road rides
this exact seat), a fresh ordinal and the synth tail (walkers,
eq/hash steps, trampolines — never items) walk live. TWO BELTS
hold the transition: the mint-time belt (a read-back row's
edges must equal the live walk over this build's own fns —
drift is a loud refusal, never a silent re-order) and the
fname-parallelism belt in the BFS itself (a row that does not
name the fn it sits under is a flatten/order bug). THE FIND the
belt caught on its first flight: a tree edit that ADDS an fn
inserts an item and shifts every later ordinal — a read-back
row's minted ordn is POSITIONAL METADATA, stale the moment the
item list moves; the fix is the read-side law (rows re-key to
the CURRENT hit position at every read; the manifest rewrites
with today's ordinals every build). The record format is
untouched — the edges live in the manifest alone (the record is
pre-rewrite by design; the rewrite is where the edge names are
born). (2026-10-30, session 102, the pair discipline whole)

**CUT 0 LANDED 2026-10-30 (session 101) — the remap's no-op
law**: on a warm-digest hit the live tables are the mint's own
(the belt's own meaning), so a CACHED ordinal's worker-local ids
already are their global ids and the per-inst remap walk over its
decoded IR is a provable no-op — now skipped whole (the delta
replay above the walk STAYS: the later ordinals' remaps consult
the maps it feeds; the walk alone is what the tables'
mint-identity proves away). Byte-invisible by construction; the
pair discipline re-flown whole beside it. The decode itself (the
~815MB floor) is the cut's remaining body. (2026-10-30, session 101, measurement-first)

C-3.1's ceiling map (check-cache.md's landed note) named the
floor this cut breaks: on the ALL-CACHES hit road at tree scale,
the PARENT decodes every cached item's serialized IR
(`inc_frag_try` → `inc_rec_scan`'s tag-1 payload →
`out.frags`) — a **~815MB standing floor** (measured: the
all-miss mixed road peaks 1.79GiB against the 2.03GiB window;
the cold road, whose IR lives in forked workers, peaks 1.40GiB),
and the edit-cycle timing row (`tools/inc-tree-edit.sh`, C-4's
standing tool) names the same floor as the cycle's dominant
share (80s cycle vs 208s cold). The decode feeds exactly three
consumers, and each has a no-IR form:

1. **THE ID REMAP** (the post-wave1 pass rewriting WalkStamp/
   WalkStampId/… local→global over every inst of every cached
   fn): on a WARM-DIGEST HIT the live tables are IDENTICAL to
   the mint's (that is what `inc_state_digest` matching MEANS —
   the belt law already refuses a drift), so every "local" id
   already IS its global id and the pass is a provable no-op —
   skippable whole, not per-item.
2. **THE ISEL** (wave-2): an asm-cache HIT needs only the
   fragment KEY — the manifest row's post-pipeline IR digest
   already carries it; the IR is needed only on an asm MISS
   (decode that ONE item then, from its record, on demand).
3. **THE EMIT TAIL** (the entry stubs iterate the ordered
   `Vec[IrFunc]`): needs each fn's name + ABI shape — the
   manifest's CalleeSig row is that signature; a stub IrFunc
   seated from the row keeps the tail's shape untouched.
4. **THE REACHABILITY BFS** (I-4 cut 3's edge lists: `ordered`
   is built from the Call/FnRef/CloRef edges of every fn's
   INSTRUCTIONS — the artifact's fn selection and order are
   derived live): the manifest must carry each row's EDGE LIST
   (the callee names, ~100-300KB at tree scale) and the mint's
   own BFS order must be recoverable — the rows ride par_items
   order, the artifact rides BFS order; either the order joins
   the manifest or the BFS runs over the edge lists directly
   (the edges are the BFS's only IR read). Found scoping the
   cut, 2026-10-30: this consumer is the design's real center.

THE LAW THIS CUT RIDES: **a warm-digest hit is a mint-identity
proof for the tables** — the fragment files, the manifest rows
and the artifact's own bytes then close the loop without the IR
ever materializing (the checksum still runs over the whole
record TEXT; only the tree-building stops — the records are
self-describing, each fn length-prefixed in its tag-1 payload,
so a skip-scan is a cursor bump). The design decisions that own
the cut: (a) the fragment trust seat — the asm files need their
own fence if the manifest does not carry their checksum (the
byte law's trust lattice must cover fragment-direct reads);
(b) the first-hit road (lower cached, asm not yet) decodes
exactly the missing items — the lazy decode's on-demand seat;
(c) the rewrite sidecar rides the same law (its rwfns are the
mac road's IR form — the sidecar's ID ROWS become the only
remap work, themselves no-ops on a warm hit). Acceptance: the
edit-cycle timing row drops by the decode's measured share; the
full-hit road's parent RSS falls by the ~815MB floor; the pair
discipline whole (bytes x4), the inc-pair fixture ladder, and
the tree-scale pair re-flown; a battery row pinning the
fragment-direct law (a full hit with the IR payloads stripped
from the records' tag-1 bodies — the scan's skip law).

## 9. I-6 — THE WARM IDENTITY ON THE EDIT ROAD (the ~815MB parent decode's last road)

**REGISTERED + FLOWN 2026-11-01 (session 109), measurement-first.**
Session 106's re-rank named the lever: the edit cycle's remaining
floor is the parent-side IR decode — NOT key breadth (the caches
miss exactly the edited fn). The flight over the standing tree
found the SEAT of the degradation: `inc_frag_try`'s skip road
(I-5 4b-2's fragment-direct read) is armed by `warmhit`, and
`warmhit` was wired to the CK GATE's pass (`inc_hit`), not to the
identity the skip road's own proof names. The warm gate folds the
WHOLE-GRAPH digest (every module's source), so ANY body edit —
the edit-cycle row's own case, table-neutral and coarse-neutral —
degrades EVERY record read to the whole-decode road: the parent
decodes 2,687 records' tag-1 bodies plus their rewrite sidecars
whole, the ~815MB floor's own seat (C-3.1's ceiling map). The
identity the stub road rides — "a warm-digest hit is a
mint-identity proof for the tables" — HELD the whole time:
`inc_state_digest` (tables ‖ the coarse fold only) is untouched
by an fn-body edit; only the gate's graph fold saw it.

THE CUT: `inc_warm_digest_stored` — the stored warm digest with
NO graph gate (the fence and the vtag held byte-for-byte from
`inc_warm_try`'s own law; road, park, item count and the graph
digest read past, gated on none), captured THE MOMENT THE GATE
MISSES and BEFORE the miss road's own mint rewrites the file (the
ordering is the soundness seat: a probe at the read seat would
compare today's freshly-minted digest against itself — a
tautology arming the stubs on table-moving edits too; found at
the desk before any flight). The arming test: the PRE-MINT stored
digest equals THIS build's `inc_state_digest` (computed over the
same final tables the replay produced) → `warmhit2` arms the skip
scans, the stub road rides, the remap is a no-op by proof, and
the fdig/eqs/hsh belts ARM with it (they key on the identity, and
the identity held — a drift there is the loud refusal it always
was). The stub road's own detection is structural (`rw_stubs`:
any empty-blocks fn), so the synth tail, the pool rows-road, the
on-demand sidecar decode and the seq-fallback refusal all follow
the content, no wiring of their own.

THE INVARIANT the gate rides: the warm file's digest is the state
under which every currently-hitting record's baked ids were last
verified or rebased (records re-mint on the miss roads, persist
on the identity roads, and a record from a divergent state can
only hit while its module source matches — the warm digest is the
store's guarantee date). A stale-vtag or rotten file never
testifies (the fence and the vtag ride the probe).

THE PIN: battery_inc's new row — mint → probe equality; a
one-byte body rot → the fence refuses (0); the empty store → 0;
the restore recovers; the store left coherent. 7/7 green.

THE FLIGHT (the A/B row over the SAME tree, the child the only
variable; flown 2026-11-01, session 110): **the wall is FLAT and
the win is MEMORY — measured, not assumed.** A (the parked HEAD
child, no probe): cycle 92-93s, peak RSS 1,523,187,712
(1.42GiB). B (the I-6 child, minted through the wasmtime lane
from the I-6 tree): warm 297s (a full re-mint — the re-keyed
vtag self-heals, the expected one-time cost), cycle 91-92s, peak
RSS **1,369,718,784 (1.28GiB) — the edit road's peak DROPS
153,468,928 bytes ≈ 146MiB (−10.1%)**, the identity arming live
in the meters ("warm-identity hold (2688 items ride the skip
scans)", lower 2687/2688, isel 2895/2896) and the byte law GREEN
(cycle == cold byte-identical, twice over two independent
heal→edit→cycle→cold sequences; the fixture pair whole —
inc-pair byte law x18 over the I-6 child; and the A/B artifacts
byte-identical to EACH OTHER — the two compiler vintages agree
on the edited tree's bytes, the strongest form the law takes).

THE WALL CORRECTION (the cut's own thesis, corrected by its own
flight): the ~815MB decode was always a MEMORY floor (C-3.1's
ceiling map said exactly this), and at native sequential read
speed it costs ~2-4s of wall — the identity saves nothing the
dev can feel. THE PHASE ATTRIBUTION (timestamped stderr, both
children the same shape): the check gate exits at +0s, the
warm-identity test lands at +70s, the skip scans complete by
+74s — **the edit cycle's wall floor is `par_warm_wave` itself:
the miss road's OWN full-tree mint of the warm streams (all
2688 items walked so the NEXT build's gated read can ride),
which the identity correctly does not skip (the streams are the
mint's output, not its input).** The next lever this names —
registered as I-7's shape below — is the WAVE SKIP: per-item
keyed delta streams (the row keys already exist; the deltas
would sit keyed beside them), so a one-fn edit re-waves exactly
its own item and replays the other 2687 from the store — the
edit cycle then rides ~(root's wave + scans + write) ≈ the
15-20s class, the 4-5x the ledger's dev seat wanted.

THE FIRST-FLIGHT RED WITNESS (held honestly, the CUT 4 verdict's
own shape): the FIRST B flight's byte law FAILED once (cycle ≠
cold; the artifacts died with the harness's tmp trap). Every
reconstruction since is GREEN: repro #1 over a clean
single-provenance store, repro #2 over the exact precondition
replayed (the interpreted battery's fixture rows seeded into
both stores under the same vtag — the only store state the first
flight provably rode), the fixture pair, and the cross-child A/B
above. The condition is unidentified — the honest limit; the
standing watches (this row's byte law, the pair, parkdiff)
re-arm at every landing.

THE STALE-SOUP WITNESS (registered beside this cut in
check-cache.md §7): the baseline's first flight ran over a
three-vintage store (a working-tree par.rho edit without the
one-shot vtag re-key) and the BYTE LAW caught it — cycle drifted
from cold with every per-key fence green. The re-key discipline is the
fence for that class; the row is the tripwire.

## 10. I-7 LANDED (session 110) — THE WAVE SKIP: per-item keyed delta streams

**REGISTERED and FLOWN and LANDED in one session (2026-11-01),
byte-law-proven at both scales.** I-6's flight named the edit
cycle's wall floor: `par_warm_wave` — the miss road minted the
warm streams by walking ALL items (+70s of the 92s cycle at
tree scale), because the streams lived keyless inside the
monolithic `build/inc/warm` body; a gate miss (the graph digest
— ANY source edit) re-waved the tree. THE CUT: the four
per-ordinal delta segments now persist as PER-ITEM KEYED SEATS
(`build/inc/wv_<key>`, the record rows' own content key — name
+ extent source digest + INC_VTAG + the coarse fold, the house
fence around each file, the ordinal deliberately absent: the
caller seats by position, never by a decoded index). On a later
miss road, every item whose seat still hits pre-fills its four
segments and the wave never sees the ordinal — the workers ride
the skip mask (mode 2's own law, one layer up), the parent's
record loop skips masked ordinals, and the wave lowers EXACTLY
the misses; `par_warm_replay` then applies the full set —
store-loaded and fresh alike, the same function unchanged. THE
SOUNDNESS is the rows' own discipline one layer down: the
deltas are order-RELATIVE (the replay seats ids as it applies,
in item order) and a pure function of the item against the
completed tables (assign_layouts' pre-seat law — the warm
surface is the lazy remainder only), so the content key covers
them whole. The monolith STAYS (the full-hit road's own gate;
the seats are the miss road's). THE IDENTITY COMPOSES: I-6's
state-digest equality arms the skip scans over the tables the
replayed seats just rebuilt — the edit cycle now rides BOTH
skips on one compare.

THE FLIGHT (tree scale, the same heal → edit → cycle → cold
sequences as I-6's row): heal 331s (a cold mint + 2,692 seat
writes), warm 22s (the full-hit road, unchanged), **cycle 23s —
the wave-seats meter live: 2,691 of 2,692 items pre-filled
(exactly the edited fn re-waved), the warm-identity hold on all
2,692, lower 2,691/2,692, isel 2,898/2,899 — the edit cycle
4.0x over I-6's 92s and 13.5x over cold (312s)**; the byte law
GREEN (cycle == cold, 11,599,872 bytes, flown twice over
independent sequences), the fixture pair whole (inc-pair byte
law x18 + every edit column over the I-7 child), battery_inc
8/8 (the seats' own row: full pre-fill round-trip digests,
per-item removal granularity, the fence's single-item refusal,
the restore coherent) and battery_native 36/36. THE PEAK, held
honestly: 1,384,333,312 (1.29GiB) on the first sequence against
I-6's 1,369,718,784 — +14.6MB (+1.1%), the seat reads' own
transients replacing the wave's — and 873,283,584 (0.81GiB) on
the second (the rusage ceiling rides which process peaked; both
sequences inside I-6's envelope); the wave-skip's promised
second memory win did NOT materialize as a stable number — the
cut's value is the WALL, and the wall is measured. THE COSTS,
named: the cold mint pays
the seat writes (+34s on a 297s mint), and the store grows one
small fenced file per item (~2,692 files at tree scale, the
per-record-file memory law's own shape).

**THE 23s SPLIT (session 110's closing profile, exec-start
timestamps): startup + load/parse + the ck replay ≈ 8s (the
check span, `ck-from-cache` 65/66 the first line); the seats
read + the one-item wave < 1s (the meter and the identity hold
land inside the same second — the wave skip's own proof); the
lower fragment scans ≈ 4s (lower-from-cache at +13s); the isel
fragment scans ≈ 8s (isel-from-cache at +21s, 2,899 fragments —
the single biggest read body left); the artifact write + tail
≈ 2s. THE NEXT LEVERS, re-ranked by this split and registered
for the queue: (a) the check span's dry+apply doubling —
C-3.1's undo-journal — LANDED session 111 (2026-11-01): the
replay walks ONCE, every mutation journaled, a mid-walk
refusal unwinds LIFO and the ck growth pops to entrance marks;
the A/B flight over the same healed tree, the child the only
variable — cycle 25s (the I-7 child) → 21s (the C-3.1 child),
the ~3-4s WALL estimate confirmed whole, the byte law green
over each child's own cycle==cold, and the dry pass's overlays
plus the divergence refusal class deleted with it
(check-cache.md's C-3.1b row carries the landing); (b) the isel
fragment reads' serialization — 8s of sequential file IO the
fork could ride (the wave's own pattern) — MEASURED and SPLIT
same session (the fly-only marker instrument, timestamps
externally by the harness: the native seat carries no clock,
W.R12's deferred tail), and the attribution CORRECTED: the
~7.5s span = the LOWER probe 4.10s (digest 0.28 + the O(rows)
row scan 0.22 + read/rsum/sidecar/decode/belts 3.24) + the
isel prelude 0.64 + the isel probe's read+fence 2.60 + wave-2
fork/wait/merge 1.71. The fdig ser is FREE (0.03s over 2,900
ordinals); the raw IO floor is 48ms (cat of all 2,899 asm
files, warm cache) — the cost is the rho-side byte-walk, never
the syscall. THE FIRST CUT (b-1, landed same session):
fence_scan's two byte passes collapsed to ONE (the fnv fold and
the body copy ride a single walk) with Vec.reserve_exact
killing the doubling growth's realloc churn — bytes out and
checksum verify unchanged; the edit cycle 21s → 19s over the
re-minted child (the day's arc 25 → 21 → 19s), the byte law
green over the row's own cycle==cold. THE REGISTERED NEXT LEVERS, by the
corrected profile: (b-2) the LOWER probe's 3.24s
read+rsum+sidecar/decode+belts body — the fork-reader shape
(the wave's own pattern; workers inherit the tables, verify the
belts in-shard, ship decoded streams home per ordinal) — **b-2
LANDED session 111: THE PROBE BROOD (inc_probe_item — ONE
per-ordinal road shared by the serial loop and the worker, the
no-copy law; park workers forked before wave-1, each walking
its shard through the whole probe road — row seat, record read,
checksum belt, sidecar, scans, belts — and shipping the decoded
streams home per ordinal through the records' own codecs; the
parent merges STRICTLY BY ORDINAL, rebuilds the manifest rows
from its own table, and treats every absent or rotten ship as a
plain miss — the wave lowers it fresh; a first-fork refusal
falls back to the serial probe whole; park==0 keeps it, the
self-build road's own law). The full-hit meter: lower-from-cache
2703 of 2703 through the brood; the edit cycle 19s → 16s (the
day's arc 25 → 21 → 19 → 16s), the row's byte law GREEN
(cycle==cold over the edit), inc-pair x18 GREEN, parkdiff GREEN
over the working tree (park-0 == park-4 == 11,632,640), and the
brood's own discriminator: the warm full-hit artifact's first
11,632,640 bytes byte-equal the cold mint's WHOLE artifact —
the +16,384 difference is a trailing ad-hoc-signature page
(THE CUT-4 MECHANISM, now visible: the signature's 16KiB
quantization at the file tail spills on some size regimes, the
code identical whole — registered as the CUT-4 watch's
resurrection, content-benign); (b-3) the isel probe's remaining
read body rides the same brood shape; the row-scan Map a 0.22s
cheap seat; OPEN beside them: the park-0 monolith road's layout
drift at tree scale (its artifact's code layout differs from
both fork roads — a compare no standing row pins; needs its own
watch before any law is claimed).**

**b-3 LANDED session 112 (2026-11-01): THE ISEL PROBE BROOD.**
The shape, b-2's own one stage later: `iprobe_one` — ONE
per-ordinal seat (the fdig via `iprobe_fdig_of`, the fragment
key via `iprobe_key_of` — the ONE key road the probe, the
wave-2 mint and the parent's belt all share, the asm read, the
fence scan) driven by both the serial fallback and the brood's
workers (the no-copy law); park readers fork after the lower
phase, each walks its shard, ships HIT PAYLOADS ONLY (the hit
flag, the key, the length, the body — a miss ships nothing, an
absent file is already a miss, so the cold road writes no ships
at all); the parent merges STRICTLY BY ORDINAL. THE SHIP BELT
(the review's own find, flown before it could ever bite): the
parent folds its OWN fdig and key for every ordinal (the ser is
~free, b-1's measurement) — a ship seats its body only when its
key equals the parent's own fold, so a stale file (a pid reuse
the child never overwrote) or a foreign vintage is a plain
miss, never a hit; `pfd` never rides a ship (it feeds the
wave-2 stub keys); a hit with a zero-length body refuses the
seat (the stub-arm law: a stub ordinal shipped empty would ride
the wave with its stub undecoded). THE FLIGHT, all green:
battery_inc 8/8, battery_ckcache 17/17, the full 2b set,
selftest 2277/0, suites 453/453; the b-3 child re-minted
through the wasmtime lane (11,632,640 bytes, codesign valid);
inc-pair GREEN (byte law x18); parkdiff GREEN over the working
tree staged by stash-create (park-0 == park-4 == 11,632,640);
the edit-cycle row GREEN twice (byte law over each cycle==cold,
ck 65/66) with the brood's own meter live — `isel-probe` 0 of
2913 on the cold road, 2912 of 2913 on the first edit cycle,
2913 of 2913 on the full-hit road. THE A/B (the child the only
variable, the same tree and store sequence, session 111's own
convention): the c31 child (b-2's compiler) cycle 21s against
the b-3 child's 18s — MINUS 3s; the registered 16s baseline
rode a quieter machine (today's same-era child re-measures at
21s), so b-3's win is measured against its own day's baseline,
held honestly. The session's own find, kept honest: the first
A/B flight RACED the b-3 solo re-flight's cold column — two
flight families held the working tree at once (session 110's
law re-hit); the harness's needle check refused loudly, the
raced source restored by hand, both rows re-flown solo and
green. REGISTERED next by the corrected picture: the row-scan
Map (a 0.22s cheap seat); THE SHIP-FILE LITTER (a new legacy
find): build/ accumulates pid-keyed `parw1_*` wave ships forever
— 96,915 files at the b-3 flight, ~2,900 per tree run, nothing
removes them (std.io has no remove seat; a gate-side sweep is
the registered shape, safe by the absent-is-a-miss law for the
probe broods — the wave's own absent record is a loud refusal,
so the sweep must ride BETWEEN runs, never mid-flight); the
park-0 monolith watch stays OPEN.**

**b-4 LANDED session 112 (2026-11-01): THE ROW-SCAN MAP SEAT,
and the cross-vintage store find.** The cut (the registered
0.22s cheap seat, plus its unregistered twin): `inc_probe_item`'s
per-item O(rows) manifest scan — the LAST row winning a
duplicate key — is now ONE `Map[i64, string]` seat built per
caller (`inc_row_map`, the serial probe and each brood worker
alike, the no-copy law), the composite key `nkey ‖ '|' ‖
hex(sdig)` exact (fn names are identifiers; the rpath belt below
still re-derives the whole content key — belt over belt); and
the parent's rowfd fill — O(rows × edges × ordered) name scans
taking the FIRST ordinal — is now ONE `Map[i64, string]` name
seat behind a `has` gate (first-wins kept whole; `Map.put`
overwrites, so the has gate is the law). THE FLIGHT: battery_inc
8/8, battery_ckcache 17/17; the b-4 child re-minted through the
wasmtime lane (11,649,024 bytes, codesign valid); inc-tree-pair
GREEN — cold 291s / mint 90s / **hit 17s** / noscar 97s, the
byte law x4, store 2711 rec + 2711 rw + 2916 asm; parkdiff GREEN
over the working tree staged by stash-create (park-0 == park-4
== 11,649,024 — the merge-touch watch re-armed); the edit-cycle
row GREEN (the row's own numbers in §4's ledger). **THE
CROSS-VINTAGE STORE FIND (the session's forensic arc, held
honestly)**: a cross-CHILD artifact compare — b-3's build of the
b-4 tree against the b-4 child's own — went RED whole (9.4M
bytes, __text +14,408 content bytes and one trailing page, 88
rc-elision rows differing, `main` −208 bytes); the attribution
ladder ran — c31's build of the same tree EQUALLED b-3's (so not
a b-3-era break), and the DECISIVE fresh-store experiment (both
stores wiped, the b-3 child's true fresh mint) came back
BYTE-EQUAL to the b-4 child's — **b-4 innocent, the Map seat
byte-neutral on fresh mints**. The RED compares were
STORE-CONTAMINATED: `INC_VTAG` is a shared literal constant
(unchanged since I-5 minted it), so every same-era child shares
ONE store keyspace, and a later child's warm build silently
re-emits an earlier child's minted forms — the rewrite sidecars
and streams are shaped by the MINTING child's tables, and the
re-emission is coherent (every belt verifies against the
manifest's own digests; two re-emitting children agree with each
other, as c31 == b3 measured) but byte-different from either
child's fresh mint — and the mix REFUSES LOUDLY where the belts
reach: the b-4 child's first edit-cycle warm column, riding the
b-3-minted store the fresh-store experiment left behind, died at
`native: eq step 0 block count drift (1 vs 0)` — the eq rewrite
belt comparing a foreign-vintage sidecar against its own
re-derivation (soundness held: a loud refusal, no wrong
artifact; the row re-flew green over a b-4-owned store). THE LAW
CANDIDATE this names: the store's
hit-road byte law is VINTAGE-SCOPED, and cross-vintage hits are
SILENT because the vtag folds nothing of the compiler's own
content. REGISTERED (the b-5 candidate): derive `INC_VTAG` from
the compiler's own graph digest at child-mint time — each
vintage then sees only its own store rows, a foreign row is a
plain miss (the standing soundness law), and the within-child
laws are unchanged; until then, cross-child artifact compares
are OUT OF CONTRACT and must not be cited as evidence. THE
MECHANISM SURVEY for b-5 (session 112's closing read):
comptime today is pure const folding — no file IO, no calls —
so a comptime self-digest needs a new capability; the
alternatives are a runtime vtag seat (the request channel
carries a mint-stamped line — conservative failure: a stale
line is a plain miss, never a wrong hit) or a harness-baked
constant; the choice is a design row, not a rushed cut. ONE
MORE WATCH RESOLVED BY THE SAME FLIGHT: the park-0 monolith
drift (b-2's OPEN registration) did NOT reproduce over the b-4
tree — the tree-pair x4 byte law's COLD column IS the
monolith/warm-lower road, byte-equal to the mint/hit/noscar
fork roads; the drift joins CUT-4 in the
registered-but-not-reproducing family, re-armed only by a
landing that touches the monolith road itself.**

**b-5 CUT 1 LANDED session 113 (2026-11-01): THE VTAG SEAT
SPLITS OUT — the design row decided.** The mechanism choice, by
the survey's own arithmetic: the HARNESS-BAKED CONSTANT (the
registration's own words — "derive INC_VTAG from the compiler's
own graph digest at child-mint time"): everything stays a pure
function of source bytes (the determinism law untouched), no
new comptime capability, no environment-coupled keys. THE SHAPE
(cut 1, the tree half): `INC_VTAG` moves out of par.rho into
`libs/compiler/vtag.rho` — a GENERATED module (the header
carries the law: never hand-edit), `use vtag.INC_VTAG` in par,
battery_inc re-pointed; `tools/inc-vtag.sh` grows the write leg
— `-w` rewrites vtag.rho from its own template when the tag
moved (the one-shot re-key law made MECHANICAL: no hand-editing
a literal inside a 7,000-line file), and `--plain DIR` folds
every *.rho under DIR's libs/compiler + std in the same
relative-path form (the mint lane's copy has no git; a faithful
copy tags EQUAL to the git mode — proven — and a stray file in
the copy over-keys, which is a plain miss, never a wrong hit).
THE EXCLUSION LAW: vtag.rho is folded out of its own digest set
(the generated constant never moves its own key — a
regenerating write is tag-stable by construction; proven by
appending scratch bytes and re-running). The re-key itself:
18428269195035562744 over 105 tracked files (the split moved
par.rho's bytes). PROOF: the tool's own rows (determinism,
self-exclusion, plain-parity, one-byte sensitivity — all green,
fly in seconds); boot builds the self compiler whole (0.6s, the
module graph resolves vtag.rho through par's use); the wasm
road runs the rebuilt module under wasmtime building
hash_law_test green (the self compiler checked and compiled the
new module whole); selftest 2277/0. CUT 2 (registered next, the
flight half): bootstrap.sh bakes the tag into the mint's copy
before the wasmtime run — then the vintage law's proof flight
(two mints, one store: the foreign vintage's rows are plain
misses, the within-child byte laws unchanged).**

**THE io.remove SEAT LANDED session 113 (2026-11-01): k.unlink,
and the linux-arm64 *at call-shape fix the survey's own family
hiding.** The litter sweep's registered "proper future seat"
(26b3e82's note: std.io has no remove) lands as the exec
family's fifth seat — `std.process.unlink(path) -> i64` (0 on
success, the raw -errno on failure, -1 exactly where the seat is
absent — the refusal-by-value law, pinned by native103's new
row and native104's E2E twin), the anchor `native_unlink`
intercepted at the native lower beside chmod/mkdir, `k.unlink`
riding the family's want/allow/rt tables (par + driver). THE
FIND the seat's survey forced, held honestly: the arm64-linux
rows of k.chmod/k.mkdir passed the DARWIN call shape (path in
x0, mode in x1) to the asm-generic numbers 53/34 — but those
entries are FCHMODAT/MKDIRAT (the plain chmod/mkdir entries do
not exist in the arm64 linux table), so both seats could only
ever answer EBADF on a live linux-arm64 child; never caught
because the ELF roads' live E2E rides the pending linux box
(N1.d1's open tail). THE FIX, one law for the family: every
path syscall after exec carries the *at shape on linux-arm64 —
AT_FDCWD (movn x0,#99) in x0, the window path in x1, the mode
in x2, fchmodat's flags lane zeroed in x3; k.unlink seats
correct from birth (unlinkat 35, flags lane zeroed — garbage x2
must not become AT_REMOVEDIR). x86_64 keeps the plain entries
(unlink 87 — no *at lane needed); darwin keeps its plain seats
(unlink 10). THE PINS: battery_native_v6's chmod/mkdir
linux-arm64 rows re-pinned (84/80 bytes, the AT_FDCWD lane at
52 — mkdir's old length-80 pin stood, the lanes around it
moved) and three new unlink rows (mac 112, linux-arm64 84,
linux-amd64 80 — every byte offset computed from the emitters'
own dump probe, then asserted). PROOF: battery_native_v6 26/26;
native103 (the refusal road, interpreted) and native104 (the
E2E fixture: write → unlink 0 → read refuses → re-unlink
negative → the wasm road answers -1) both green through `rho
run`; the minted child's native104 column rides the landing
flight; selftest + battery_inc 8/8 + battery_ckcache 17/17
beside. The harness sweep stays the interim rider (a rho-side
sweep needs the child to run it — the seat is the prerequisite,
the sweep port is a registered follow-up).**

**b-5 CUT 2 LANDED session 113 (2026-11-01): THE VINTAGE BAKE,
the vintage law's flight, and the ck store's foreign-vintage
HIT the flight itself caught.** THE BAKE: bootstrap's wasmtime
mint lane regenerates the copy's vtag.rho through the tool's
`--plain` mode before compiling — the child's baked tag is the
digest of the sources that mint ACTUALLY COMPILES (a faithfully
re-keyed tree bakes idempotent; a STALE tree — a landing that
missed the one-shot re-key — bakes the TRUE digest, silently
healing the stale-soup class at the mint; the k.unlink
landing's own mint rode exactly that heal). THE FLIGHT
(tools/inc-vintage.sh, the law's own harness): child A from the
committed tree, cold/mint/hit green x3 with the hit lines
present; child B = one comment byte in lex/lib.rho minted from
a copy (tag moved, semantics identical); B over A's store must
plain-miss EVERY row and produce byte-equal bytes. **THE FIND,
first flight, held honestly: the inc store obeyed the law whole
(warm/lower/rewrite/isel all silent — the vtag rides their
keys) but the CK STORE HIT 1 of 1** — `driver.CACHE_VER`
("ck5") is a SCHEMA axis with no vintage: check-cache.md's own
"one bump refuses both caches" law existed only as prose. The
hit was LATENT for the comment-byte class (a1 == b1 measured —
identical codegen; the fixture's own source digests keyed the
row) but a real checker edit would replay an earlier child's
stale conclusions through the same door. THE FIX:
`driver.ck_ver()` = CACHE_VER + ':' + decimal INC_VTAG — the
schema axis keeps its seat, the vintage rides behind it, and
both production call sites (par's build-road store gate,
zz_selfcli's ckdigest verb) pass the whole string; ckcache
itself stays driver-free (the ver rides in as a parameter, the
extraction law). THE LAW RE-FLOWN GREEN: child A (the ck_ver
tree) cold/mint/hit x3; child B over A's store — NO cache line
whole (the ck row now plain-misses with the rest), bytes equal
A's cold; child B's own second build hits its own rows; child
B's cold-over-wiped-store byte-equal. THE STANDING LAW, now
structural: cross-vintage store rows are plain misses at every
layer — the "OUT OF CONTRACT" registration on cross-child
artifact compares RETIRES (a cross-child compare over a shared
store is now just a cold build, coherent by the belts); the
within-child laws (byte pair, edit cycle, parkdiff) unchanged.
REGISTERED follow-up: a rho-side litter sweep riding a child
with process.unlink (the seat landed beside this cut); the
linux-arm64 *at lanes' live E2E rides the pending linux box.

**THE RHO-SIDE SWEEP SEATED (session 113's window tail, 2026-11-02):
tools/ships_sweep.rho** — the litter sweep IN RHO, riding std.fs
on the INTERPRETER road (which reaches the real fs with absolute
paths — the registration's "needs the child to run it" premise
was too narrow; no new intrinsic was required, std.fs.remove
sufficed all along). First live run: 1,096 dead ships out of
build/ between families. The shell sweep stays the STRUCTURAL
form (find -delete scales past 100k files; the rho one is the
language-surface proof and the future child-ridden form);
tests/std/sweep_test.rho pins the law self-cleaning (the three
prefixes die, the survivor stands, the temp dir removes at the
end — no tree litter from the suite).
