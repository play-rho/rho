# The check-side cache — the design

The acceptance goal stays the 2-second edit-recompile cycle for the
rho self-build. `docs/incremental.md` §5 names the residual wall: with
every tail cache landed (I-1..I-4) an edit cycle is ~0.4s boot-seat
check + ~0.5-1.0s replay + 0.2s lower/isel + write ≈ 1.2-2s — but the
DEV seat is the self compiler checking its own 2350-fn tree, measured
~2s for load+check alone (session 93's timestamped phases: load+check
~2s; LOWER 265.4s; rewrites+rc 23.8s; isel+write ~100s). The check
phase is the floor this document breaks. The design is a cache over
`check_all` under the same non-negotiable constraint inherited whole:
**the byte law** — a cached-check build must produce bytes identical
to a cold build of the same tree, proven by pair compares. Four
landed laws carry over verbatim and are REUSED, not reinvented:

- **THE COMPLETION LAW** (`ir/lay.rho:1111-1129`, the enum half
  `1471-1504`): `assign_layouts`/`assign_es` pre-register every
  generic instance from `ck.ginsts` before any fn lowers — so the
  lower's table state is a pure function of the CHECKED graph, and a
  check replay that seats `ck.ginsts` identically seats the lower's
  starting tables identically.
- **THE CHILD-ID REMAP LAW** (`par.rho:417-807`) and **THE SYMMETRIC
  WARM LAW** (`par.rho:819-1007`): keyed-idempotent delta replay in a
  fixed order, first encounter owning the id, ids never stored raw.
  The check cache lifts this shape from registry ids to CHECKER
  REGISTRATIONS (ginsts, folds, materialized impl members).
- **THE DECL-IDENTITY LAW** (`check/lib.rho:1586-1601`): a decl's
  identity is name + owner + home path + `span.off` — "a module
  cannot seat two same-named decls at one byte offset". Check records
  address stamps by exactly this key.
- **THE ITEM LAW** (`par.rho:2076-2147`): cache identity is the NAME,
  never the ordinal. The check cache's unit is the MODULE keyed by
  `m.path` (an inserted fn shifts no module path).

## 1. The check phase's state — what is pure, what is ordered

The self checker's pipeline is `modsys.load` (read + normalize +
parse + use-resolution, DFS from the root — `modsys/lib.rho:714-760`;
a module is pushed to `g.modules` BEFORE its own uses resolve, so the
vec is pre-order with the ROOT FIRST, probed: the 64-module self-tree
closure dumps `zz_selfcli.rho` first, `std/io` second), then
`check.check_graph` (`check/lib.rho:191-202` → `syms.rho:438-460`:
prelude install + per-module symbol tables for ALL modules — name
resolution is table-driven off PARSED decls, never off checked
state), then `check.check_all` (`check/lib.rho:8952-9237`): per
module in `g.modules` order — `fold_consts`/`fold_statics`
(`comptime.rho:363-496`), then the per-decl pass (enum cycles,
annotation validation, then at `9204-9213` the body lane:
`fn_check` for fns, `check_impl_decl` for impls, the test wrapper).
The Ck struct (`syms.rho:109-194`) splits three ways:

**(a) Per-module, pure functions of the parsed graph.** The node
stamps `check_impl_decl` applies to ITS OWN module's decls — the
receiver-type stamp (`2363-2377`), the owner-generics graft into
member gparams (`2381-2398`), the §25 Self-substitution onto member
signatures (`2399-2421`), the default-member materialization
(`2300-2362`, clones appended to the impl and registered into the
module's syms) — and the consumer-side instance stamp `e.texprs =
[w]` (`4457-4458`). Each is a pure function of the module's own
decls plus its closure's PARSED decls (trait signatures, struct
gparams). Same class: the module's statics rows, test rows, warns,
and its own consts' fold results.

**(b) Cross-module, order-dependent shared state — the honest list:**
- `ck.consts` (`syms.rho:152`): ONE map keyed by BARE NAME, filled
  first-wins (`comptime.rho:368`, `eval_const` resolves through it at
  `53-70`). Fold order is module order; a later module's same-named
  const is silently SKIPPED, and a later module's fold reads any
  earlier module's value through the bare name — closure-blind. The
  tree's own const inits are all literal today (surveyed), so the
  hazard is latent, not live.
- `ck.ginsts` (`syms.rho:156`, the registry comment: "first-use order
  is the driver's lowering order"): the generic-instance registry,
  deduped by the decl-identity key, MINTED inside
  `instantiate_with` (`check/lib.rho:1584-1738`) — the clone is
  built pure (decl + targs), then RE-CHECKED (a clean-scope
  `fn_check` at `1724`), and a clone's re-check mints NESTED
  instances ("the registry grows before the driver reads it",
  `1700-1703`). Whether a module MINTS or DEDUPES an instance depends
  on who minted earlier in the walk.
- The syms mutation: materialized default members are registered
  into the OWNER's symbol table at the owner's turn
  (`check/lib.rho:2334-2353`); only modules ordered AFTER the owner
  see them in candidate collection.
- `ck.err`/`ck.err2` (`syms.rho:814-822`): first-refusal-wins over
  the walk. Cached records exist only for clean modules, so a replay
  that stops where the cold walk stops reproduces the diagnostic
  text exactly.
- `ck.g.modules` order itself — it drives check order, walker-id
  order (`lay.rho:1075-1099`, prelude-then-BFS), the lower's fn walk
  and the ginst item tail (`driver/lib.rho:4701-4783`), and the
  statics band offsets (`4838-4853`, GCELL_BASE in `ck.statics`
  order).

**(c) Transients with no cache role** — locals, scope_floor,
cur_blk/oin_frames, labels, cur_gps, alt_home, emit_ladder,
in_unsafe, cur_ret, tail_offs (reset per fn, `check/lib.rho:8630`),
cur_mod. Saved and restored around every re-check
(`check/lib.rho:1704-1731`).

The one pass-order hazard class, named and excluded by law: any lane
keying on MUTABLE member-node state rather than static decl state.
The vec-default investigation
(`docs/status-log/2026-10-27-vec-default-boot-divergence.md` §3)
proves the shape by instrumentation: boot's want lane read the
member's gparams BEFORE std's graft/pin pass reached the node, saw
`gparams==0`, and leaked a raw `SelfT` ret; the self twin keys the
same lane off the OWNER STRUCT's declared gparams
(`check/lib.rho:4436`) — static information, order-free. That report
is the hazard class the cache key must make unrepresentable: an
interface digest encodes WHAT a module exports, never WHEN a pass
reached a node.

## 2. THE KEY LAW

**THE INTERFACE DIGEST.** For a module M, `iface(M)` = fnv1a64
(`std/hash/lib.rho:7`) over, in decl order: the module path; every
pub type decl's SIGNATURE SURFACE — name, gparams (with bounds),
field names/types/visibility, variant rows, trait member signatures
plus a has-default bit; every fn/method signature — name, owner,
gparams, param types + mut/variadic bits, ret (param NAMES excluded:
invisible to callers, and excluding them is what makes a rename a
non-event); every impl decl — (trait, target, targs, gparams) plus
the provided-method NAME SET; every pub const's name AND FOLDED
VALUE (a dep const's value is consumer-visible through the comptime
fold — it is semantically a macro output, and the fold reads by bare
name); every extern's name + type; the use/reexport binding map (a
facade's `pub use` changes how ITS items resolve for importers).
BODIES ARE EXCLUDED — that exclusion is the entire win: a dep's
fn-body edit leaves `iface(D)` unchanged, so every consumer's key
still hits. Derived summaries ride in place of source where they are
what consumers observe (const values, has-default bits).

**THE STATE-IN-KEY LAW, CHECK SIDE.** key(M) = fnv of: (1) M's
source digest (over the NORMALIZED text — the parse input, not the
raw file); (2) for each D in M's use/reexport closure
(`modsys.Module.closure`), the pair (D.path, iface(D)); (3) the
compiler version tag (the same `pub const` in `driver/lib.rho`
incremental.md §1 names — one bump refuses BOTH caches)
[CORRECTED BY MEASUREMENT, b-5 cut 2, 2026-11-01: element (3) as
implemented folded only `driver.CACHE_VER` ("ck5" — a SCHEMA
axis, bumped by hand when the record shape moves), NOT the
compiler-content tag; the vintage flight's foreign-vintage column
proved the gap live (a different-vintage child over another
child's store: every inc row plain-missed, the ck manifest HIT
1 of 1 — latent, not active, but a real checker edit would
replay stale conclusions). The seat is now `driver.ck_ver()` =
CACHE_VER + ':' + decimal INC_VTAG (the generated vtag.rho
constant, b-5 cut 1): schema AND vintage in one string fold,
both production call sites (par's build-road gate, zz_selfcli's
ckdigest verb) switched to it — one re-key refuses every store
row whole, as this element always claimed]; (4) the
road (`ck.road`, 0..3 — the native facts table folds per road at
CHECK time, `driver/lib.rho:4669-4681`; the wasm road's
`have_threads`/`--set` pre-puts at `6062+` likewise ride: the
set-map name→value list and the threads flag are key elements); (5)
THE ORDER FRAME: the ordered module-path list digest of `g.modules`
(an edit that adds a use edge re-frames everything — refuse whole,
one compare, rare); and (6) THE FOLD-PREFIX DIGEST — a rolling fnv
over (path, const name, folded value) for every const folded before
M's turn. Element (6) is the soundness backstop the bare-name map
forces: a private-const value edit in an earlier module is invisible
to every interface digest yet changes what M's folds read; the
prefix digest catches it. Only const-affecting edits cascade through
(6) — fn-body edits touch neither (2) nor (6), which is the common
loop.

What invalidates, cheapest first: own source edit → own record
misses (+ iface(M) recomputes → consumers miss — correct, signature
edits are rare); dep body edit, interface unchanged → consumers HIT;
dep interface edit → consumers miss; new/removed const anywhere
earlier in the frame → fold-prefix misses the tail; new use edge →
order-frame digest → whole-graph miss; version/road/set bump →
whole-cache refuse.

## 3. The replay problem — what the lower consumes and how a hit seats it

Checked-phase OUTPUT the lower reads (all roads;
`driver/lib.rho:4658-4783` native, `6046-6280` wasm/test,
`dump_ir` at `5737-5753`, the dump road `6414-6449`): the MUTATED AST
(the stamped tree — the lower re-walks it with `expr_ty` as its type
oracle and pushes `ck.locals` in lockstep, `ir/lower.rho:6,21`;
`comptime_bool` re-folds conditions at `1647`; `ck.consts` is read
directly at `2313`/`4728`), `ck.ginsts` (the ordered registry —
clones lowered as items at `driver/lib.rho:4774-4783`/
`par.rho:2141`, and SCANNED BY NODE REFERENCE inside the lower,
`ir/lower.rho:6157, 7119, 11926, 12370` — `inst.f == target` is
pointer equality), `ck.statics` (band offsets), `ck.tests`, and —
through `assign_layouts`/`assign_es` — the completion-law tables
(registry growth the lowerer matches: `ls.walkers`,
`slice_elems`, `cmp_keys`/`cmp_plans` — `lay.rho:406-459`, all
idempotent-by-key, all re-derived every build from ck at
`1081-1131`/`1471-1505`). The `CalleeSig` table is NOT check output
(built from LOWERED funcs at `driver/lib.rho:4784-4806`) — the check
cache never seats it; the lower-side cache owns its rows
(incremental.md §5).

**THE LIVE-TREE LAW.** A hit never reconstructs nodes from bytes.
The tree is always obtained live (parse, or the AST codec of C-4's
measurement-gated half); the record applies STAMPS onto it. This
preserves every pointer-equality site (`inst.f == target`, the
syms' Node references) for free — a serialize-everything design
would break the lower's own scans. Record format, per module: the
verdict (clean); the stamp list — (decl-identity key, stamp kind,
payload) for receiver stamps, grafts, Self pins, texprs stamps; the
materialized-member list (re-DERIVED at replay via
`clone_default_member` from the live trait decl — pure, interface-
keyed — then registered into syms in record order); the fold delta
(name → CVal, applied put-if-absent: first-wins replayed is
first-wins); statics/tests/warns rows; the ginst delta — the ordered
instance keys (decl-identity + `targs_key`) minted inside this
module's span, NESTED mints inline at their encounter position (the
clone NODES are re-minted pure via the `instantiate_with` build
path, `1611-1698`, against the live decl — the record pins them
VALIDATED, skipping the re-check, and carries the clone's own
texprs/nested stamps like any stamp row); and the INHERITANCE LIST —
the instance keys this module's check CONSUMED without minting (the
tag-8 shape from incremental.md §2, lifted to check). Replay runs
records in `g.modules` order (**THE ORDER-REPLAY LAW** — the shared
tables grow exactly as the cold walk grew them). An inherited key
that no longer resolves (the earlier module that minted it changed
and no longer does) REFUSES LOUDLY and the module re-checks live —
**THE MISS-BY-DEFAULT LAW**, inherited verbatim: the gate always
prefers a miss to an unsound hit.

## 4. The honest arithmetic

Measured (session 93, cited): self-seat sequential self-build —
load+check ~2s; the boot seat checks the same tree in ~0.4s
(incremental.md §5): a ~5x self-seat factor. Probed this analysis
(boot seat, read-only): `rho check --dump-types` over the whole
64-module self-tree closure (~3.3MB of source) = 0.334s wall
including dump-string building; `--dump-ast` of `ir/lower.rho`
(464,838 B) = 0.019s → lex+parse ≈ 40ms/MB on the boot seat; a
tiny file costs 2ms fixed. (`rho fmt` is NOT a parse proxy — its
printer is non-linear: 2.3s on lower.rho vs 0.5s on the half-size
driver/lib.rho.) ESTIMATES, labeled as such, applying the 5x factor
and ~130ms boot-seat parse for the closure: the self-seat ~2s splits
≈ load+parse 0.6-0.7s + the check walk (folds, decl pass, clone
re-checks) 1.2-1.3s. With C-2 landed (records replayed, tree still
parsed): ≈ 0.7s parse + ≤0.2s replay ≈ ~0.9s — the wall HALVES.
With C-4's AST codec IF decode beats parse by the ~3x the irser
precedent suggests: ≈ 0.3-0.5s. The ginst set is small
(incremental.md §3; O(10²) instances against ~2350 plain items), so
re-minting clone NODES is cheap once their re-CHECKS are skipped.
The cycle ledger then reads: check seat 0.3-0.9s + incremental.md's
tail floor 1.2-2.0s ≈ 1.5-2.9s on the dev seat — AT the bar with
C-2, comfortably inside it only if the codec's decode rate
cooperates. That measurement decides C-4's second half; it is not
assumed here.

**Session 104's measured correction — THE STAMP SEAT INDEX, and
the arithmetic's check-side error.** The native tree-scale full
hit measured 50s wall with the check span (first marker to
"checked") at ~36s of it — nowhere near the ~0.9s this section's
model predicted. macOS `sample` over the span (symbolized against
the child's own symtab, slide-corrected): **51-60% of all frames
sat in `ckcache.stamp_rows`** — the texprs/pins stamping walker
scanned EVERY record row at EVERY AST node (`row.decl == decl &&
row.off == n.span.off`, a string compare per row per node), O(nodes
× rows) per module, twice (dry + apply), across 66 modules. THE
INDEX (landed, session 104): `rows_of_decl` filters the module's
rows to the one decl being walked — one O(rows) string scan per
decl up front, the per-node match a u32 offset compare alone, and
a row-less decl's body (the common case) walks free; row order
within a seat is preserved (the seats list carries ascending
indices), the applied mask and the never-seated refusal are
byte-identical in law. **Measured after: the same full hit rides
25s wall** — the check span's stamp share gone whole; the byte law
x18 + the fresh-root column green over a re-minted child. The
residual profile RE-RANKS the levers: the load/parse family
(`try_base`/`resolve_use`/`load_module`/`parse_bin`, ~44% of the
post-fix check-side samples on the mint road) is now the check
span's biggest body — C-4's parked AST codec half moves to the
front of the queue, exactly the decision gate this section
registered; the dry+apply doubling was C-3.1's undo-journal
(**LANDED session 111, below — the replay walks once, the cycle
column −4s at tree scale**), and the forked-brood wait is
mint-road only.

**Cut 2, same session — THE PROBE CACHE: the load path's whole-file
existence probes.** modsys's `readable()` reads the ENTIRE file to
test existence (the io surface has no stat), and the use-path walk
probes the same facade paths once per use statement — every
`use std.collections.…` re-read `std/collections/lib.rho` whole and
discarded it, tens of MB per tree build. THE LAW: a probe's answer
is immutable within a build (the loader never writes sources
mid-build), so the Graph carries the answers (`probes: Map[bool,
string]`; `readable_g` at every g-in-scope site — the once-per-build
seats, find_pkg_dir/std_base/the entry check, stay on the plain
read). Measured: the full hit 25s → 21s (the day's arc 50 → 21s),
every cache riding whole; the byte law x18 + the tree pair re-flown
green. The load span's REMAINING body is the parse itself — C-4's
AST codec half owns it from here.

## 5. Storage and trust

The manifest (`build/ck/manifest`, atomically rewritten): schema
tag; version tag; road + set-map digest; the order-frame digest; one
row per module — path, source digest, the closure's (path, iface)
pairs, fold-prefix digest, record path + FNV checksum. The store:
one small file per module record at `build/ck/rec_<key>` — the
per-record-file memory law (the parent rides <3MB under the 2GiB
window; whole-stream reads died at ordinal 416, session 94) carries
over from parw1 unchanged. `build/ck` joins `build/ring` and
`build/inc` under the cache law (`make clean` preserves it —
made true in session 104: the find's name list had missed `ck`,
so every clean took the store the doc claimed stayed). **The
store-directory law** (session 104, the same cut): the mint owns
its root — `replay_rows`/`mint_store` mkdir `build/ck` before
any store write rides (EEXIST the non-error, all-soft the tail);
the interpreted seat's mkdir refuses by value, which is why the
gate pre-makes the directory at leg 2b for the interpreted
battery's own direct writes (the battery's "the harness made it"
comment, made structural).
Trust rides the same three exploits as incremental.md §4: record
checksums (bit rot), the digest lattice in the key (a hit across a
state change is impossible by construction), and the byte-law pair —
every gate run adds a cached-check-vs-cold-check column. The parked-
child divergence leg (gate leg 15) backstops a forgotten version-tag
bump. The body lives in its own module (`libs/compiler/ckcache.rho`,
the par.rho extraction law — session 95's find: a `use driver`
closure pulling the body forked interpreter children over an arena
cliff); the batteries' cold lane stays the default (the park-sentinel
shape: ckcache off = today's byte-identical road).

## 6. The staged landing plan

- **C-1 — THE DIGEST MINT (inert).** Compute and persist source +
  interface digests per module beside a normal check; no reads, no
  behavior change. Proof: digest determinism rows (battery_front's
  seat): same tree twice → identical digests; a dep BODY edit →
  `iface` unchanged; a signature edit → `iface` changes; the
  interface-digest battery's red/green is pure digest compare. Byte-
  law tie-in: none needed beyond the standing pair (the mint writes
  files only). Risk: nil.
  **LANDED 2026-10-29 (session 95, the ckdigest verb).**
  **C-2a LANDED 2026-10-29 (session 100) — THE RECORD MINT
  (inert)**: the check walk now OBSERVES itself — a collector
  (`ck.rec`, reset per module in `check_all`, closed into
  `ck.recs` in g.modules order) logs one row per mutation the
  walk applies to the lower's input: the fold delta
  (`fold_consts`'s puts; the prelude seed and `--set` puts sit
  before check_all and ride the key, never a row), the impl
  stamps (materialized trait defaults, receiver stamps, owner-
  generics grafts, Self pins — keyed by the impl decl's span
  seat, the checker's own law that trait impls live in the
  target's home module keeping every stamp inside one module),
  the one body-level mutation (`e.texprs = [w]` on the
  self-less generic associated call, §25's want-driven instance
  — `Vec.default()`'s own form — addressed by span.off, the
  tail_offs identity law), and the ginst stream (mint logged AT
  THE REGISTRY PUSH so the enclosing seat precedes its nested
  mints — the stream's order IS the registry's growth order;
  dedupe hits log the inherit). The codec lives in ckcache.rho
  (the extraction law holds — byte helpers local, PINNED
  against driver's ser_* by a battery row; the Ty codec covers
  every variant; the CVal codec rides `std.wasm.f64_bits` and
  the INVERSE moved to std.wasm as f64_from_bits, single-sited
  out of driver/irser — backends/wasm/code.rho's older twin
  stays registered debt, untouched). The file form: one record
  per module at `build/ck/rec_<hex16(key)>` under C-1's own
  key law — schema byte, the streams plus the home-attributed
  statics/tests rows, an fnv trailer; the ckdigest verb mints
  them beside the manifest (a missing build/ck is a soft note —
  the interpreted roads cannot mkdir; CACHE_VER rides ck2).
  Proof: battery_ckcache 7/7 (the pin row; the Ty/CVal
  round-trips; the record round-trip with rot refused at
  head/body/tail and truncation refused; the collector's SHAPE
  over a standing fixture — trait default + both methods'
  stamps + mint-then-inherit + the Vec.default texprs stamp +
  the mint stream an in-order subsequence of the live registry;
  determinism; the edit-sensitivity law — a dep BODY edit
  leaves every record byte standing, a VALUE edit moves its own
  fold row), the fixture mint byte-identical across runs, and
  the whole battery set green (the collector never feeds back).
  The replay is C-2b's.
  **C-2b-core LANDED 2026-10-30 (session 100) — THE REPLAY
  ENGINE + THE NODE-ROW DISCOVERY**: writing the replay found
  what the mint's survey had missed — the walk pins INFERRED
  BINDER TYPES on Let and pattern nodes (ty_ann — the oin freeze
  re-pins them), pins INTRINSIC ids on Call nodes (19 sites), and
  REWRITES bare path patterns to their variant form — and the
  lower reads all three (the freeze comment says it outright).
  The record grew the unified NODE-ROW stream (schema 3): one
  row kind per mutation class — 1 texprs (Method), 2 ty_ann
  (Let/PatBind/…), 3 intr (Call), 4 pat-variant (Path) — each
  addressed by (decl name, span.off), a monomorphized clone's
  rows disambiguated from its original by the decl name
  (fn_check now threads ck.cur_decl). The replay itself
  (ckcache.rec_replay) mirrors the mint site-for-site onto the
  LIVE parsed tree: folds put-if-absent in stream order, members
  re-derived through clone_default_member from the live trait
  decl and registered into syms, receiver/graft/pin rows applied
  by impl seat + method name, the ginst stream re-minted PURE
  through build_ginst_clone (extracted from instantiate_with's
  build arm — the re-check skipped, the record pins it
  validated) with mints pushed in encounter order and inherits
  resolved against the live registry (a dangling seat refuses
  loudly — the miss-by-default law), node rows applied by a
  total expression walker (noresurrect's own shape) that
  VERIFIES every row found its seat, then statics/tests seated
  home-attributed and the module's warn texts re-appended
  verbatim (schema 3 also replaced the warn count with the
  texts — a count cannot replay). driver.dump_types_of(ck)
  extracted beside dump_types(path) as the replay's own proof
  lane. Proof: battery_ckcache 8/8 — the replay-equals-cold row
  (a fresh check_graph + replay vs the cold walk: the TYPE DUMPS
  byte-equal — every signature, shape and binder — the ginst
  registry equal in seats, order and clone shapes, the fold map
  and statics/tests tables equal, and a FOREIGN record refusing
  on the module guard), plus the standing 7 rows re-pinned on
  the node stream.
  **C-2b-gate LANDED 2026-10-30 (session 100) — THE WHOLE-GRAPH
  GATE + the par hook, and THE FRESH-KEY LAW it taught**: the
  first form computed the manifest's keys POST-walk — and the
  walk STAMPS the tree (receiver stamps, Self pins, materialized
  members) while iface digests read decl state, so post-walk
  keys describe the stamped tree and can NEVER be reproduced at
  read time (the probe's verdict: "the key moved" at the root,
  every build). THE LAW: the manifest and the records are
  addressed by FRESH-TREE keys — gate_rows runs a fold-only pass
  (fold_consts per module in g.modules order; idempotent with
  the walk's own folds, which re-run as no-ops over it) and
  digest_rows over the fresh parse; the cold fallback mints
  under the SAME rows (one address law both ways). ck_from_
  ckstore is the build road's one entrance with THE ROAD LAW:
  one FRESH check_graph per build (a replayed ck is stamped —
  its ifaces move and re-stamping refuses by the checker's own
  seal laws). The gate: compare EVERY module row against
  build/ck's manifest (path + key, count, order), then scan and
  replay the records in order, all-or-nothing; any miss falls
  back to the cold walk and the cold path re-mints (self-healing;
  stale records under moved keys linger content-addressed and
  unread — the sweep is a later cut). The PAR road calls the
  entrance in place of check.check_all, riding the INC knob
  (INC:0 = the cold law's own form — no gate, no mint; the
  harness columns' semantics stand); the driver's sequential
  road stays the audit lane (no gate by design). build/ck is
  HARNESS-OWNED (build/inc's own law — the compiler never
  mkdirs; a missing dir is the mint's soft note). The meter —
  "native: ck-from-cache (N modules)" — prints at the ROAD
  ENTRANCE only (the pure replay_rows never prints: the
  interpreted test runner fails any block with stderr — its own
  law, found the hard way). THREE more finds on the way: the
  manifest parse's key column read from byte 7 (the "  key "
  prefix is six — every parsed key lost its first hex digit and
  every gate silently missed; the battery's hit assertion now
  calls replay_rows DIRECTLY so a silent cold fallback cannot
  read green); a BOOT CODEGEN DEFECT, REGISTERED and dodged —
  CLOSED 2026-10-30 (session 101): the never-block match arm in
  a value seat, both shapes (the mixed arm and the all-diverging
  match) fixed in emit_enum.c with explicit unreachables, the
  canary re-pinned +1 byte, the fixture in the corpus;
  and std.process.mkdir in the par closure was removed in
  review (the wasm road's extern surface — the harness-owned
  dir law above). The DEEPEST find — THE SELF-CORRUPTING
  STORE: the gate's fold-only pass pre-seats ck.consts, so the
  cold fallback's re-walk skips the const puts (put-if-absent)
  while the collector recorded rows only on the seat-winning
  put — the re-mint's records came up SHORTER and, under the
  mac io seat's no-O_TRUNC law, the shrunken re-write left the
  old tail on the file (a trailer belonging to another body;
  one record in sixty-six, the checksum refusing). THE FOLD-
  ROW LAW: the row rides every const visit, the put stays
  if-absent, the replay is idempotent over repeats — the
  re-mint writes byte-identical records and the store stops
  eating itself. **THE PRELUDE SEAT (the review pass's own tree
  find, the class the fixture could not see): the first pair
  over the re-minted child missed EVERY gate with "the
  instance's home module '<prelude>' is absent" — a user span
  instantiating an owner-generic method on a PRELUDE type
  (`Option.get` over `Option[i32]`, off 1540 of the embedded
  source) mints a ginst row whose home is the PSEUDO-module,
  and the replay's home resolution scanned g.modules alone. The
  fix: the prelude resolves against the LIVE ck.prelude (the
  prelude parses from one embedded source — its decl seats are
  as deterministic as any file's). The fixture grew pg's
  `oo.get()` (appended at the END so the standing offset pins
  held) and the shape row pins the prelude-home row BY NAME —
  the whole ladder (collect, encode, replay, gate) now rides
  the class. The miss-reason METER joined the entrance
  ("native: ck-miss (<reason>)" — the progress-marker law: a
  silent fallback is indistinguishable from a broken gate at
  flight time).**
  **THE METHOD SEAT (the same flight's second find, one meter
  line deeper): "a node row never found its seat
  (close_check@93378)" — a dot-call parses as ONE Method node
  carrying its own receiver AND arguments, and the replay's
  expression walker had NO Method arm: every stamp inside a
  method call's arguments (a struct-literal field's
  Vec.default(), close_check's own shape) was unreachable. The
  walker grew the arm (and the ASSIGN arm with it —
  `self.cur = Vec.default()`, close_check@93504's own shape);
  the fixture grew Cell.fill's method-argument and assignment
  Vec.default()s (again appended at the end) and the shape row
  pins the fill rows by name.**
  **VALIDATE-THEN-APPLY (the flight's structural product): the
  first fallback form RE-PARSED a second graph after a refused
  replay — and the fork road's workers died of "out of memory"
  at three different ordinals, every flight, while the INC:0
  single-tree road ran green end to end on the same child:
  **THE FRAGMENTATION FIND** — a second graph's peak
  permanently fragments the class ladder's big classes (no
  coalescing by design), and the fork workers' own IR
  allocations inherit the shards. THE LAW: ONE GRAPH FROM
  BIRTH TO FORK. rec_replay grew a dry mode (the same body,
  dry=true): every seat resolved and verified with the tree
  untouched — the fold puts stay (ck.consts is idempotent
  state, never the tree) and the ginst mints still push (the
  registry feeds the later modules' inherit verification; the
  apply re-resolves them as seated and reuses the pushed
  clones — the collision-tolerant form the per-module gate
  will generalize). The materialized members ride a VIRTUAL
  table in dry (the apply's later arms seat against them
  exactly as they will seat against the pushed clones), and
  THE PENDING OVERLAY closes the pin arm's own read-after-
  write (the receiver stamp types params[0]; a pin row's
  verification reads through the promise). replay_rows runs
  the two sweeps: dry over EVERY module — any refusal falls
  back to the cold walk over the caller's CLEAN tree (the
  re-parse law REPEALED) — then apply, a refusal there being
  a dry/apply divergence, refused loudly. The battery's gate
  row poisons a record semantically and pins the whole loop.** Proof: battery_ckcache 9/9 — the gate row
  (cold mint over a private ver; the DIRECT hit through
  gate_rows + replay_rows; the entrance over a fresh graph with
  the dump byte-equal; a moved-key miss falling back with the
  dump byte-equal) — plus the batteries re-flown and the
  tree-scale pair re-flown over the re-minted child (the ck
  meter riding the mint/hit columns, bytes identical x4).
- **C-2b — THE RECORD REPLAY (conservative).** Mint full records
  (stamps, folds, statics/tests/warns, ginst deltas WITH the
  fold-prefix and order-frame in the key); on a WHOLE-GRAPH key hit,
  replay all records in order; any element mismatch → full cold
  re-check (the gate is all-or-nothing at first — no per-module
  partial hits yet). Proof ladder: (1) replayed `ck` vs cold `ck` —
  `--dump-types` byte-equal (the typarity form) on fixtures, then
  the self tree; (2) the ginst-sequence digest (ordered decl-
  identity + targs keys over `ck.ginsts`) equal; (3) artifacts
  byte-equal through `build` on all roads (the pair discipline's new
  column). Byte-law tie-in: every proof IS the byte law.
  **LANDED 2026-10-30 (session 100) whole — C-2b-core (the replay
  engine, the node-row stream) + C-2b-gate (the whole-graph gate,
  the fresh-key law, the par hook, validate-then-apply); the
  landed narratives live in C-2a's block above. The landing's
  own review pass tightened three seams: the ckdigest verb now
  mints under the SAME fresh-key rows as the build road (its
  post-walk-keyed write_records form retired with the law it
  violated — dead records by construction); a dry/apply
  divergence in the entrance refuses the build LOUDLY instead of
  walking a half-stamped tree into phantom seal refusals; the
  pair harness's cold-column comment states the INC:0
  independence it actually pins.**
- **C-3 — THE GINST REBASE (per-module granularity).** Move the
  ginst axis from key-borne (any prefix change misses the tail) to
  record-borne: drop the ginst prefix from the key, trust the
  inheritance lists, rebind on replay, refuse dangling keys loudly
  (the tag-8 ladder: first WITHOUT rebase — C-2's form — then with).
  A single-module edit now misses exactly that module; later modules
  hit and rebase. The fold axis STAYS key-borne (a rebased fold
  value would be a silent semantic change — no rebase there, ever).
  Proof: the fixture ladder of incremental.md I-3 (96/97/98/100/101
  incremental == cold byte-for-byte, then the self tree, then the
  single-fn-edit harness as a standing gate row) re-run with the
  check cache in front of the lower cache.
  **LANDED 2026-10-30 (session 100) — THE PER-MODULE GATE + THE
  GINST REBIND, and THE MEMORY FIND that forced the shape**: the
  C-2b-gate pair re-flight DIED in the hit column — every cache
  rode, and the parent OOM'd in the entry stub's Asm.emit8 —
  because the whole-graph replay held ALL the records
  simultaneously across its scan-all/dry-all/apply-all sweeps, a
  resident layer under the parent's emit tail on the razor-edged
  2GiB window (the fragmentation find's own class, in the parent
  this time). THE LAW: ONE RECORD AT A TIME — replay_rows became
  THE MIXED ROAD: each module's row compares INDEPENDENTLY
  against the manifest (path + key at the seat; a short manifest
  misses the tail); a hit reads exactly one record, runs its own
  dry/apply pair, and drops it before the next module (66x less
  simultaneous record memory at tree scale); a miss cold-walks
  exactly that module through check.check_module (check_all's
  loop body extracted whole, behavior-identical — the collector
  opens and closes inside, so the cold lane MINTS its own record
  under its fresh key and the store self-heals per module); the
  manifest rewrites whole at the end over today's rows, only when
  something missed (a full hit writes byte-identical bytes — and
  the mac seat's no-O_TRUNC law prefers no write). A dry refusal
  rolls the registry back to the module's mark (the dry-pushed
  clones die with the record that pinned them — a cold walk after
  a partial dry would otherwise INHERIT never-validated clones);
  an apply refusal after a clean dry stays the loud divergence.
  THE REBIND: a ginst row records an ENCOUNTER — the mint bit is
  the mint-time view, advisory only; the replay DERIVES
  mint-or-inherit against the LIVE registry (a seat present is an
  inherit reusing the seated clone — its minter in this build an
  earlier record or a cold module; a seat absent is a pure mint
  through build_ginst_clone at this encounter's position), so a
  dep's body edit that moves a mint across modules never
  false-misses a consumer — the two refusal classes of the
  whole-graph form ("a mint row found its seat already taken",
  "an inherit row's seat is absent") are GONE, replaced by
  derivation. The trust basis is the store's own: whoever minted
  the instance in THIS build validated it (a hit record's pure
  mint under its record's pin, a cold module's live re-check),
  and the key lattice pins the decl shape and targs. The fold
  axis stays key-borne untouched. The entrance shrank to the
  shell: the meter reads "ck-from-cache (H of N modules)" with
  one ck-miss note line per missed module; the whole-graph clean-
  tree fallback block is GONE (the mixed road subsumes it); the
  fold-refusal path (the tree's own diagnostic) stands. The
  ckdigest verb mints through the same per-module law via
  mint_store (its whole-graph lane, over a full check_all);
  CACHE_VER rides ck4 (old stores refuse once and re-mint).
  Proofs: battery_ckcache 13/13 — the granularity row (a dep
  body edit misses exactly the dep — hits == total - 1, the note
  names it, the mixed ride's dump and registry seat-equal the
  cold walk of the same tree, and the healed store hits whole on
  the second ride), the rebind row (a minter that stops minting:
  the consumer's recorded INHERIT row finds no seat and rebinds
  to a pure mint — the pre-rebind form refused here — with the
  registry never losing the instance), and the reversed rebind
  row (an earlier cold module's mint re-seats a later record's
  own: the recorded MINT row derives the inherit, the clone
  reused, the registry growing exactly once) — plus the standing
  ten re-pinned (the gate row's poison case now rides the MIXED
  road: the semantically rotten record refuses at its own dry,
  rolls back, cold-walks exactly that module and heals). The
  fixture grew the dep's dep_pg (the cross-module carrier —
  root-first order taught the rows: MAIN mints, the dep
  inherits). The tree-scale pair re-flown: the hit column rides
  ck-from-cache under the per-module road and PASSES where the
  whole-graph form OOM'd.
  **C-3.1 LANDED 2026-10-30 (session 101) — THE CEILING MAP +
  the merge reserve**: the second pair death (asm_frag_merge)
  forced the honest measurement — cold road 1.40GiB, mint road
  1.23GiB, ALL-MISS mixed road 1.79GiB (no replay at all!) —
  naming the stack: the inc cache's parent-side IR decode (I-3's
  gate slot-fill, 2632 records) is a ~815MB standing floor, the
  ck replay's marginal is ~240MB, the mac runtime's heap ceiling
  is 0x7F000000 ≈ 2.03GiB baked into every child — any two of
  the three collide at tree scale, and the ck cache pushed an
  already-heavy road over. The cheap seats landed first: the
  artifact merge's EXACT RESERVE (Vec.reserve_exact in std +
  Asm.reserve + the wave-2 block sizing one block from every
  fragment's own leading byte count + 1MiB tail slack —
  byte-invisible, the doubling law's late ~24MiB ask with the
  old copy alive is gone) and the NUMERIC ginst seat scans
  (gi_off_num replaces the format-per-entry string churn,
  hundreds of thousands of transients at tree scale). The child
  re-minted; THE HIT ROAD PASSES — ck-from-cache (66 of 66),
  peak 1.75GiB, ~290MB headroom. The registered next levers if
  the tree outgrows the window again: raising the ceiling
  itself (a kernel-constant change; every artifact's bytes move,
  the whole ring re-flights) — the dry-pass undo-journal below
  LANDED and closed its line.
  **C-3.1b LANDED 2026-11-01 (session 111) — THE UNDO JOURNAL:
  the replay walks ONCE.** The dry+apply doubling is deleted
  whole: the walk is the apply pass (the pass every byte law
  already proved), every mutation JOURNALED — the impl.methods
  pushes, the syms fns puts (load-bearing: check_graph pre-mints
  every module's table, so an unwound put must leave no trace),
  the receiver/param/ret pins, and the four stamp kinds — and a
  mid-walk refusal UNWINDS through the journal LIFO (later
  mutations may read earlier ones' state; restoring backwards
  reproduces the walk's own dependency order) with the ck-level
  growth (ginsts/statics/tests/warns) popped to entrance marks,
  `rec_replay_unwind` the one all-or-nothing seat the production
  loop and the battery's unwind row both drive. The dry pass's
  own machinery died with it — the VirtMem/PendingTy overlays
  (unreachable loops over an always-empty vec on the single-pass
  road) and the dry/apply DIVERGENCE refusal class (a walk
  cannot diverge from itself; the loud refusal arm deleted). The
  entries hold node handles beside captured old values; the
  vec-replacing stamps (texprs/segs) assign fresh vecs, so the
  captures survive alias-or-copy. THE PIN: battery_ckcache's
  unwind row — the dep record's last node row rotted to a span
  no tree carries (the refusal lands at the applied-check, AFTER
  the member push, the syms put and the stamps journaled), the
  seat unwinds, and the GOOD record then rides the unwound ck
  exactly as it rode a never-touched one (dump, registry and
  tables equal, both lanes strictly in g.modules order). THE
  FLIGHT (A/B, tree scale, the same healed tree, the child the
  only variable): A (the I-7 child) cycle 25s / cold 244s; B
  (the C-3.1 child, minted through the wasmtime lane,
  11,607,552 bytes, codesign valid) cycle **21s** / cold 241s —
  **−4s, the registered ~3-4s estimate confirmed**, ck 65/66,
  the byte law green over each child's own cycle==cold. The
  test's own finds ride the log: `u8` is a type name and cannot
  bind (the battery's load refusal caught it), and
  `dec_recs_of` ALIASES the ck's collected rows — a second
  decode shares storage, so the rot rode its own cold ck.
- **C-4 — THE SEAT (the timing cut).** **CUT 1 LANDED 2026-10-30
  (session 101) — the handshake's data seat + THE EDIT-CYCLE
  TIMING ROW as a standing tool**: the manifest carries the
  GINST-SEQUENCE DIGEST (ginst_seq_digest — name, owner, home,
  targs per entry in growth order; the span offset DELIBERATELY
  does not ride: it is the record ADDRESSING identity, and a body
  edit one byte above a generic fn shifts it without touching the
  instance — the fixture's own probe, idf 258->259 — while the
  class-3 gate cares about the SET and the ORDER, never the byte
  seat; battery_ckcache pins determinism, the manifest line, a
  no-instance body edit leaving it standing, and a new instance
  moving it). The honest note on the reader side: the inc gate's
  class-3 compare already rides the warm digest (a superset, over
  tables that must be built anyway) — the line's value is the
  DATA SEAT for I-3's future rebase narrowing, not a saving today.
  tools/inc-tree-edit.sh joins the harness family: THE EDIT CYCLE
  ITSELF at tree scale — warm, a one-token body edit of the
  root's split_lines (iface-neutral, no consumer exists, restored
  by trap), the timed cycle (the root's ck record misses and
  re-mints, every other module hits and REBINDS, ck 65 of 66; the
  root's lower records miss on the source digest, 2636/2637; its
  isel fragment HITS — the cast folds to the same constant, the
  fragment keys on the IR digest, the caches differing BY
  DESIGN), and the cold column over the EDITED tree with both
  stores wiped — bytes identical over the edit. FIRST FLIGHT'S
  ROW: warm 138s (a re-mint) / cycle 80s / cold 208s — the edit
  cycle 2.6x over cold, and the row names the floor honestly:
  the cycle's cost is the parent's full IR decode (~815MB, the
  C-3.1 ceiling map) plus the artifact write, NOT the check seat —
  the AST codec's ~10s parse saving is not the lever at tree
  scale, and the codec stays ungated until the dev-seat ledger
  says otherwise. The full dev-seat cycle:
  record replay + (measurement-gated) the AST codec — binary,
  battery_irser's round-trip form as its proof row, its own split
  file if the battery closure grows past the interpreted-memory
  cliff — plus the joint manifest handshake with `build/inc`: the
  check replay's ginst-sequence digest feeds incremental.md §3's
  class-3 gate directly (one compare replaces re-derivation), and
  the check cache's interface digests are OFFERED to the lower cache
  as a future key narrowing (its own re-proof, not smuggled in
  here). Proof: the TIMING ROW — the edit cycle measured on the dev
  seat, acceptance per §4's ledger — plus the whole pair suite.
  **THE LEDGER SPOKE (session 104's re-profile, §4's correction
  above): the codec moves to the queue's FRONT.** After the stamp
  index and the probe cache, the load/parse family
  (try_base/resolve_use/load_module/parse_bin) is the check
  span's biggest body, and the parse itself is the whole remaining
  share of it. THE REGISTERED SHAPE: CUT 0 is the MEASUREMENT
  this section always gated on (decode-vs-parse over the closure's
  ~3.3MB, the irser precedent's ~3x the bar, measured through the
  interpreter AND the child); CUT 1 the codec itself — ParsedFile
  serialized per module beside the ck record (content-addressed on
  the source digest already in the key, the same trust lattice:
  digest in key, checksum in record, the byte law on the dump
  legs), the load road decoding on a hit and parsing only the
  miss, the astparity legs re-flown as the codec's own
  equivalence proof; CUT 2 the joint handshake incremental.md
  §3's class-3 gate was waiting on (one compare replaces the
  ginst-sequence re-derivation — the data seat C-4 cut 1 already
  landed). Proof per cut: the TIMING ROW plus the pair suite; the
  canary unmoved (the codec is dump-and-bytes invisible on the
  hit road by construction).
- **C-4 CUT 0 — THE MEASUREMENT, TAKEN (session 105): the codec
  does NOT clear the gate; CUT 1 parks.** The probe: a
  presence-bitmap ParsedFile codec (one u64 mask over the 63
  variable fields in declaration order, payloads only when
  present, a per-file string pool, byte-at-a-time reader — the
  irser house style), round-trip proven over the WHOLE closure
  both roads (digest + re-encode byte law, 77/77 green, enc
  3.16x source). TIMING ROW, native child road (77 files,
  3,682,778 source bytes, best-of-two walls, noop baseline):
  parse seat 0.908s / ser 1.17s / decode 0.572s — **decode 1.59x
  under parse**; interpreter road (20-file 531KB subset):
  parse 10.81s / decode 8.68s — **1.25x**. The bar was ~3x (the
  irser precedent's figure); the AST codec's decode shares the
  node-construction cost with parse (both allocate the node and
  its default Vecs — the dominant term), so the byte-walk
  advantage caps at ~1.5x. THE ARITHMETIC: a 0.3s saving on the
  21s tree-scale hit road (~1.5%) against the codec's own costs
  (mint-road ser +1.2s per tree, store rows at 3.16x source, the
  astparity re-proofs, the trust lattice) — the codec earns
  nothing at these numbers. **The queue re-ranks**: the load
  span's remaining levers are C-3.1's dry+apply undo-journal
  (now a memory lever first) and the registered lower-side
  narrowing; the codec stays parked until a decode shape that
  skips per-node default construction changes the arithmetic.
  The probe parks at /tmp (the sandbox form — nothing in the
  tree moved for it); its two FINDS ride the log (session 105):
  the clock seats (boot pins clock_time_get deterministically;
  the native road refuses the wasm extern) forced external
  timing, and the shift-typing parity defect (below) broke the
  mask constants on the child road until they became literals.

## 7. Named risks, held honestly

- **Comptime fold order (the dirtiest surface).** `ck.consts` is
  bare-name, first-wins, closure-blind (§1b). The cache preserves it
  exactly by order-replay + the fold-prefix key, but the UNDERLYING
  law is unpinned: boot's constfold is a FIXPOINT with path-qualified
  resolution (`boot/src/constfold.c:1,180` — probes this analysis:
  boot accepts cross-module AND forward-referenced const inits),
  while self's `fold_consts` reads single-pass over the bare-name
  map (`comptime.rho:363-435`) — a latent boot/self divergence in
  exactly the vec-default class. C-2's first commit lands the
  typarity row that pins whichever way self behaves today; if it is
  red on self, the fold law is fixed FIRST (the cache must key on a
  law, not on an accident).
- **Parity battery sensitivity — a feature.** typarity 162/162,
  astparity 211/211, tokparity 206/206 compare boot and self check
  output; the cached road must be dump-invisible or the rows go red.
  The record codec and the (optional) AST codec carry round-trip
  rows in battery_irser's form; a cache bug is a red gate, never a
  silent miscompile.
- **Interaction with I-1..I-4 — who invalidates whom.** The lower
  cache keys on the FILE-BY-FILE closure digest (stricter than the
  interface digest): a dep body edit misses lower records for all
  closure consumers while check records hit. That disagreement is
  by design and harmless — the caches are independent, and the
  check replay's outputs are byte-identical to cold by C-2's proof,
  so no lower key input moves (the warm digest, fn source digests
  are computed over the same bytes). The one real hazard: the lower
  consumes the STAMPED tree while keying on SOURCE text — a stamp
  bug would desync them silently; the pair discipline is the only
  guard, which is why every cut's proof is the byte pair. The
  version tag refuses both caches at once. [TRUE ONLY SINCE b-5
  cut 2 (2026-11-01): until then the ck side folded the schema
  string alone and a foreign-vintage child replayed another
  child's check rows — the correction bracket at the
  STATE-IN-KEY LAW's element (3) carries the find; driver.ck_ver()
  is the one-tag law, seated.] [CORRECTED BY
  MEASUREMENT, session 106: the per-item key has NOT carried the
  closure digest since I-3 cut 2b — it is name + extent-digest +
  INC_VTAG + the coarse interface fold, and the edit-cycle row over
  a FRESHLY MINTED child proves it: a one-token iface-neutral body
  edit of the root's split_lines misses EXACTLY the edited fn at
  every layer (ck 65/66, rewrite-from-cache 2685/2686,
  isel-from-cache 2893/2894), cycle 76s against cold 314s with the
  byte law green over the edit — the "registered narrowing" this
  bullet promised is LANDED, and the cycle's remaining floor is the
  parent-side IR decode and the artifact write, not key breadth.]
  [THE STALE-SOUP WITNESS, session 109: the edit-cycle row was
  flown once over a store holding THREE tree vintages — a par.rho
  edit had landed in the working tree WITHOUT the one-shot vtag
  re-key, so rows minted over the older vintages still hit by
  their module-scoped keys — and the CYCLE artifact drifted from
  the cold one with every per-key fence green (ck 65/66, lower
  2685/2688, rewrite 2685/2688, isel 2895/2896, all belts quiet):
  the edit road's row consumption (warmhit 0, rows refresh
  silently) can seat tree-global context — pool order, the names
  digest — that a module-scoped key cannot see. The ONE-SHOT
  RE-KEY LAW is the fence for exactly this class, and the byte
  law caught its violation loudly — the system as designed; a
  clean-vintage re-run of the same row was GREEN whole (warm 96s
  / cycle 93s / cold 300s). The discipline stands: every par.rho
  landing re-keys INC_VTAG before any store-riding flight.]
- **Checker statefulness beyond the graph.** The materialized-
  default syms mutation makes candidate sets order-dependent (§1b);
  the order-replay law holds it, but any NEW check-time mutation of
  shared tables lands without a cache-visible law unless the record
  schema grows — the record schema is therefore versioned by the
  same version tag. texprs stamps and per-fn transients are
  record-local and safe. The `--set`/`have_threads` pre-puts are
  key elements, not state.
- **The LSP and the boot seat never see this cache.** The check
  cache lives in the self compiler only; boot's C checker (0.4s) and
  its LSP keep their cold law — one more parity surface to keep
  honest, and the reason every proof row runs the cached road
  against the cold SELF road, not against boot.

## Porting note

This document ports to `docs/check-cache.md` beside
`docs/incremental.md`, whose structure and voice it mirrors. It
rides AFTER I-1..I-4 prove the lower-side discipline: C-2's pair
column presumes the incremental harness exists, and C-4's handshake
presumes `build/inc` is real. Nothing here requires a compiler-
semantics change; the one candidate (retiring the bare-name consts
map) is explicitly NOT taken — it would move cold bytes and re-prove
the canary from scratch, and the fold-prefix key makes it
unnecessary. No code in this arc touches `build/ring` or the
batteries' cold lanes.
