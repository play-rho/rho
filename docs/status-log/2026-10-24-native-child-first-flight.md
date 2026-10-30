# Status log — 2026-10-24 … the native child's first flight

**LIVE** — the newest sessions land here, newest entry first. Covers the
Fn2 seat arc: the function-value family on both native isels, the first
self-compiled native child (wasm byte-identical, native-on-native execs
under codesign), the six latent native defects its flight caught, and
the measured memory wall beyond the 2GiB window law.

Session log of the rho roadmap: newest entry first. Cut at the
session-87 boundary out of
[2026-10-21--10-22-n1x-native-close.md](2026-10-21--10-22-n1x-native-close.md)
on 2026-10-24 (the 1,000-line archive law — the file sat at 916). The
index is [docs/status-log.md](../status-log.md); the roadmap index is
[TODO.md](../../TODO.md).

---

### Session 100 (2026-10-30, early II): C-2b-gate — the whole-graph gate, the fresh-key law, and three finds

The gate landed with the par hook (the entrance replaces
check.check_all on the par road, riding the INC knob; the
sequential road stays the audit lane), and its first flight
taught THE FRESH-KEY LAW: the manifest's keys were computed
POST-walk, but the walk STAMPS the tree (receiver stamps, Self
pins, materialized members) and iface digests read decl state —
post-walk keys describe the stamped tree and can never be
reproduced at read time (the interpreted probe over the self
tree: "the key moved" at the root, every build). The law: keys
are computed over the FRESH parse by a fold-only pass
(idempotent with the walk's own folds), and the cold fallback
mints under the SAME rows. THE ROAD LAW came with it: one fresh
check_graph per build — a replayed ck is stamped (re-stamping
refuses by the seal laws). Three more finds, all closed in the
landing: (1) the manifest parse's key column read from byte 7
of "  key <hex>" — six is the prefix — every parsed key lost
its first digit and the gate silently missed; the battery's hit
assertion now calls replay_rows DIRECTLY (a silent cold
fallback cannot read green); (2) THE INTERPRETED TEST RUNNER
FAILS ANY BLOCK WITH STDERR — the meter moved from the pure
replay to the road entrance (meters belong to the road); (3) A
BOOT CODEGEN DEFECT, REGISTERED: a let-position match arm whose
block only returns (a never-block value arm) compiles to INVALID
WASM — "expected i32 but nothing on stack", caught by wasmtime
at compile, twice in ck_from_ckstore's evolution, both times
dodged by flattening; the defect is boot's, open. Also dodged
in review: std.process.mkdir in the par closure (the wasm
road's extern surface — build/ck is HARNESS-OWNED, build/inc's
own law). And the FOURTH find, the deepest — THE SELF-CORRUPTING
STORE: the first tree flights minted a valid store and still
missed every gate, the root record alone failing its checksum.
The chain: the gate's fold-only pass pre-seats ck.consts, so
the cold fallback's re-walk SKIPS the const puts (put-if-
absent) — and the collector only recorded rows on the seat-
winning put — so the re-mint's records came up SHORTER, and
under the mac io seat's no-O_TRUNC law the shrunken re-write
left the old tail on the root's record: a file whose trailer
was another body's. THE FIX, the fold-row law: the row rides
EVERY const visit (the put stays if-absent — first-wins
stands; the replay is idempotent over repeats), so the re-mint
writes byte-identical records and the store stops eating
itself. Proofs: battery_ckcache 9/9 (the gate row now proves
the hit DIRECTLY), the battery set re-flown green, and the
tree-scale pair over the re-minted child — the ck meter riding
the mint/hit columns, bytes identical x4. CACHE_VER ck3.

The landing's review pass (session 100, the commit's own): the
mint's manifest header printed a FAKE-EMPTY setmap (the
manifest_text_rows extraction dropped the set list — the header
must carry the mint's own fold set, the same list the keys
embed); the harness's noscar grep rode `|| true` before the
column even ran (dead code — now a real assertion: records stay
by design, the gate must hit); the session's zz_t5/zz_t6 probes
deleted untracked (their findings pin in the battery row; the
vtag set is the TRACKED sources by the tool's own law); INC_VTAG
recomputed over the final tree.

THE REVIEW'S OWN TREE FIND — THE PRELUDE SEAT: the first pair
over the re-minted child missed EVERY gate, and the new
miss-reason meter ("native: ck-miss (<reason>)" — the
progress-marker law's own form; a silent fallback is
indistinguishable from a broken gate at flight time) named it
in one line: "the instance's home module '<prelude>' is
absent". A user span instantiating an owner-generic method on a
PRELUDE type (Option.get over Option[i32]) mints a ginst row
whose home is the pseudo-module; the replay resolved homes
against g.modules alone. The fixture could never see the class
(it never instantiated a prelude generic) — the fix seats the
prelude against the LIVE ck.prelude, the fixture grew pg's
`oo.get()` (appended at the end so the standing offset pins
held), and the shape row pins the prelude-home row by name.

THE SECOND FIND, one meter line deeper — THE METHOD SEAT: with
the prelude seated the gate refused again, at "a node row never
found its seat (close_check@93378 kind 1)" in driver/lib.rho —
off 93378 is the `Vec.default()` of `params:` inside the IrBlock
struct literal, itself an ARGUMENT of the dot-call
`self.blocks.push(...)`. A dot-call parses as ONE Method node
carrying its own receiver AND arguments — and the replay's
expression walker had no Method arm, so every stamp inside a
method call's arguments was unreachable (the battery's fixture
only ever stamped through let-inits and path-calls). The walker
grew the arm; the fixture grew Cell.fill's
`self.take(Cell { xs: Vec.default() })` and the shape row pins
the fill row by name.

THE THIRD FIND, two layers deep — THE FRAGMENTATION FIND and
VALIDATE-THEN-APPLY: with both seats fixed the fallback DIED
on phantom diagnostics ("unknown type 'BuildOut'", "the
Default member's shape is sealed") — a refused replay had
already stamped the shared tree. The first fix re-parsed a
second graph for the fallback — and the fork road's workers
then died of "out of memory" at three different ordinals,
every flight, while the INC:0 single-tree road ran green end
to end on the same child: a second graph's peak permanently
fragments the class ladder's big classes (no coalescing by
design), and the fork workers inherit the shards. THE LAW:
ONE GRAPH FROM BIRTH TO FORK. rec_replay grew a dry mode —
every seat resolved and verified with the tree untouched
(the fold puts stay: ck.consts is idempotent state, never
the tree; the ginst mints still push: the registry feeds the
later modules' inherit verification, and the apply re-resolves
them as seated, reusing the pushed clones); the materialized
members ride a VIRTUAL table the later arms seat against; the
PENDING OVERLAY closes the pin arm's own read-after-write
(the receiver stamp types params[0] — a pin's verification
reads through the promise). replay_rows runs dry over every
module — any refusal falls back over the caller's CLEAN tree
— then applies; a refusal there is a divergence, refused
loudly. The dry pass found the pin gap itself on its first
flight ("a pin rode an untyped param for 'eq'" — std's own
Eq default member).

Along the way: TWO STALE self-build runs from the session's end
(23:51/23:53, 2h20m of CPU each) were found still burning and
killed, and one selfcli.txt collision (a debug probe and a
build sharing the request file — session 38's own lesson,
re-learned) invalidated one debug run before the serial-lane
discipline took over. The pair re-flown over the re-minted
child, bytes identical x4, the ck meter riding the hit/noscar
columns.

THE COMMIT'S OWN REVIEW PASS (the pre-commit audit, all
batteries re-flown green first: ckcache 10/10 with the NEW verb
row, front 54/54, irser 5/5, inc 6/6, ir 10/10, stmt 50/50,
wasm 27/27, macho 24/24, native 151/151, selfrun 29/29 + floor
24/24 + opt 10/10, kernel 2/2) tightened three seams the flight
could not see: (1) THE CKDIGEST VERB still minted under
POST-WALK keys — write_records computed digest_rows over the
checked tree, violating the fresh-key law the gate had just
taught (dead records by construction, an unreadable store from
the one tool whose product IS the store); the verb now computes
gate_rows over the seeded fresh tree, walks the same ck, and
mints through mint_store — ONE address law with the build
road — while the retired write_records/manifest_text forms were
deleted, and battery_ckcache's new row pins it sharp: a fresh
graph's gate must HIT the verb's own store directly (the
post-walk form refuses "the key moved" on every module);
battery_front's ckb_manifest helper moved to manifest_text_rows
over its own post-walk rows (a like-for-like determinism lane).
(2) THE DIVERGENCE HOLE: an apply-sweep refusal after a clean
dry sweep fell into the clean-tree fallback whose own comment
promises it is for dry refusals only — over a half-stamped tree
the cold walk would echo phantom seal refusals; the entrance now
refuses the build loudly, carrying the divergence text. (3) The
pair harness's cold-column comment claimed the column sees NO
store while the code deliberately leaves one standing — the
comment now states the actual law (INC:0 never consults the
store; byte independence is the assertion). INC_VTAG recomputed
over the final tree.

---

### Session 100 (2026-10-30, early): C-2b-core — THE REPLAY ENGINE + the node-row discovery

Writing the replay found what C-2a's mint survey had missed: the
check walk pins INFERRED BINDER TYPES on Let and pattern nodes
(ty_ann — including the oin freeze's re-pin), pins INTRINSIC ids
on Call nodes (19 sites in expr_ty's resolution arms), and
REWRITES bare path patterns to their variant form — and the
LOWER reads all three (the freeze site's own comment: "the
lowering's re-walk reads the pin"). The record grew the unified
NODE-ROW stream (schema 3, one row kind per mutation class:
texprs / ty_ann / intr / pat-variant, each addressed by decl
name + span seat — fn_check now threads ck.cur_decl so a
monomorphized clone's rows never alias its original's spans).
The replay (ckcache.rec_replay) mirrors the mint site-for-site
onto the LIVE parsed tree — folds put-if-absent, members
re-derived through clone_default_member and registered, the
stamps applied by impl seat, the ginst stream re-minted PURE
through build_ginst_clone (extracted from instantiate_with's
build arm; the re-check skipped, the record pins it validated)
with inherits resolved against the live registry and dangling
seats refusing loudly; a total expression walker (noresurrect's
own shape) applies and VERIFIES every node row found its seat;
statics/tests seat home-attributed; warn TEXTS re-append
verbatim (a count cannot replay — schema 3's second change).
driver.dump_types_of(ck) landed beside dump_types(path) as the
proof lane. Proof: battery_ckcache 8/8 — the new
replay-equals-cold row: fresh check_graph + replay vs the cold
walk, TYPE DUMPS byte-equal, the ginst registry equal in seats
order and clone shapes, fold/statics/tests tables equal, a
foreign record refused on the module guard. The standing seven
rows re-pinned on the node stream. CACHE_VER ck3; INC_VTAG
4130090335330864500. The GATE and the driver hook — where the
hit road's 12s check share halves — remain C-2b's second half.

---

### Session 100 (2026-10-29, night II): C-2a — THE CHECK-RECORD MINT (inert)

The check-cache arc's second cut, landed per §6's registered
split: the check walk now OBSERVES itself. A collector rides Ck
(`ck.rec`, opened per module in check_all, closed into `ck.recs`
in g.modules order) and logs one row per mutation the walk applies
to the lower's input — the fold delta (fold_consts's puts), the
impl stamps (materialized trait defaults, receiver stamps,
owner-generics grafts, Self pins — keyed by the impl's span seat;
the checker's own law that trait impls live in the target's HOME
MODULE keeps every stamp inside one module's record), the ONE
body-level mutation (e.texprs on the self-less generic associated
call, §25's want-driven instance, addressed by span.off — the
tail_offs identity law), and the ginst stream (the mint logged AT
THE REGISTRY PUSH so nested mints ride inline after their
enclosing seat; dedupe hits log the inherit — the stream's order
IS the registry's growth order). The codec lives in ckcache.rho:
local byte helpers PINNED against driver's ser_* by a battery row
(the extraction law's price, paid visibly), a Ty codec over every
variant, the CVal codec on std.wasm.f64_bits — and f64's INVERSE
moved to std.wasm as f64_from_bits, single-sited out of
driver/irser (backends/wasm/code.rho's older twin stays registered
debt). One record per module at build/ck/rec_<hex16(key)> under
C-1's key law, schema byte + streams + home-attributed
statics/tests rows + an fnv trailer; the ckdigest verb mints them
beside the manifest (a missing build/ck dir is a soft note — the
interpreted roads cannot mkdir). CACHE_VER rides ck2; INC_VTAG
14174027458157718401. Proofs: battery_ckcache 7/7 — the pin row,
the Ty/CVal round-trips, the record round-trip (rot refused at
head/body/tail, truncation refused), the collector's SHAPE over a
standing fixture (trait default + both methods' stamps +
mint-then-inherit + the Vec.default texprs stamp + the mint
stream an in-order subsequence of the live registry), determinism
(two checks, identical bytes), and the edit-sensitivity law (a
dep BODY edit leaves every record byte standing — C-2's win's own
precondition; a VALUE edit moves its own fold row). The fixture
mint is byte-identical across runs; the whole battery set re-ran
green (the collector never feeds back into the walk). The replay
is C-2b's, the timing cut the arc exists for.

finds on the way: rho's grammar laws the fixture taught the hard
way — trait members comma-separate, struct methods are FREE fns
named Owner.method, `make` is a keyword (an associated fn may not
take the name), impl targets take TYPE VARIABLES not concrete
instantiations, and the checker's cross-module generic inference
refusal (f57264a's registered row) reaches the fixture's first
form too — the §25 texprs stamp's real trigger is the zero-arg
self-less generic associated call, `Vec.default()`'s own shape.

---

### Session 100 (2026-10-29, night): I-4 cut 4 LANDED (the id rows) + the tree pair as a standing tool

Cut 4 — THE ID ROWS — landed as `3b3216b` after a full review
and re-proof of the previous session's uncommitted draft: the
sidecar's fns carry WalkStamp/WalkStampId/WalkStampReg/EqStep/
HashStep ids that are POSITIONS in the walker/slice-elem/cmp
tables, and a REACHED struct inserted early shifts every walker
id past it — the riders' sidecars served stale positions through
every cache (the red probe: 23 of 25 items rode, the bytes
differed from cold). The fix lifts the tag-8 law to the sidecar
(schema 2): the mint logs one IncInh row (kind, key, content
digest) per id-bearing site through the live tables; the
interleave REBASES each id before the literal patch (content
drift refuses loudly — the state digest's backstop; a position
move re-seats silently), a row-count drift refuses, and old
sidecars refuse on the schema byte (a silent miss, self-healing).
One harness defect closed with it: inc-pair's fail() deleted the
tmp dir BEFORE the edit columns' EXIT traps restored their
fixtures — the tmp dir now survives a failure on purpose.
Proofs re-run whole: battery_irser 5/5, battery_inc 6/6, inc-pair
GREEN with the new WALKER-SHIFT column standing (ids re-seated,
riders keep their hits, incremental == cold, exec clean).

The tree-scale pair, hand-flown by every session since I-3,
landed as a TOOL (`tools/inc-tree-pair.sh`, the same law as
inc-pair at fixture scale): four columns (cold INC:0 / mint /
hit / noscar — records stay, rw_*+asm_* erased), the byte law
x4, whole-ride greps, per-column wall seconds, the store's
composition counts, a per-column kill cap (default 900s). Its
first flight IS cut 4's missing tree-scale proof: **cold 208s ==
mint 89s == hit 27s == noscar 85s BYTES-IDENTICAL x4**, every
cache riding whole (lower 2534/2534, rewrite 2534/2534, isel
2699/2699 — the synth fns' fragments ride too on a no-edit
road), the store 2534 rec + 2534 rw + 2699 asm + warm +
manifest, the hit road 7.7x over cold. The cut-4 rebase cost is
inside the noise (hit 28s → 27s against cut 3). The row names
the next lever honestly: of the 27s hit road, check is ~12s
(docs/check-cache.md C-2's own target) and the isel+macho merge
tail ~10s.

---
---
(the pre-95 landed record — the Fn2 seat arc, sessions 88–94 — moved
verbatim to
[2026-10-24--10-27-fn2-arc-record.md](2026-10-24--10-27-fn2-arc-record.md)
at the 1,400-line soft cut, session 97)

### Session 99 (2026-10-29, evening, III): I-4 cut 3 — THE EDGE LISTS (the reachability BFS was quadratic)

The registered per-fn edge lists, landed as a pure algorithmic
cut (no cache): the BFS dequeued each name by scanning the
WHOLE fn table per dequeue — O(queue × funcs) string compares,
~6.7M at tree scale — plus a second linear seen-scan per edge;
one linear pass now builds the name index (first occurrence
wins, the sig table's own by-name law) and each fn's
Call/FnRef/CloRef edge list in inst order, and the BFS walks
lists by map probe. The discovery order and the dynamic dedup
are preserved exactly (repeats ride the lists, the seen map
dedups at discovery, every push keeps its seat) — the proof is
the byte law itself: any order drift in `ordered` moves every
artifact. The belt grows its own meter ("native: reach (N
fns)"). Proofs: battery_irser 5/5, battery_inc 6/6, inc-pair
GREEN x18, and the self-tree pair at 2529 items: cold 276s ==
mint 285s == hit 28s == noscar 112s BYTES-IDENTICAL x4 — the
hit road 36s → 28s (the belt's 9s share was mostly the BFS),
every cache riding whole (2529/2529/2529/2692). INC_VTAG
14883923134468651252; the child re-minted (wasmtime lane).

### Session 99 (2026-10-29, evening, II): I-4 cut 2 — THE ASM-FRAGMENT CACHE (the isel's own 49s share comes home)

Profile-first: the 75s full-hit road split check 12s / read
gate 3s / pre-isel belt 9s / isel+macho 49s — the isel is 65%
of the road. The wave-2 worker already isels each fn to a
self-contained fragment merged by ordinal, and its own
signature (f, names, mac) is the proof the fragment needs
nothing but: the fn's POST-REWRITE ser bytes (pool offsets and
walker ids are Consts and WalkStamps INSIDE them), the
call-target NAMESPACE digest (order-sensitive — an insertion
above shifts every callee index after it), the seat byte and
the vtag. Key = fnv(ser_irfn ‖ names-digest ‖ INC_VTAG ‖ seat
2) — computed in the worker per fn (the parent folds the
namespace digest once before the fork); the record is the
fragment bytes under the SHARED FENCE, extracted from cut 1's
sidecar into fence_build/fence_scan (the store's one fence law
now — rw_rec rebased onto it, byte-format identical); a refusal
is a silent miss, the live isel runs, the mint re-writes
(self-healing), and the workers ship their hit counts home in
the wave stream's close record — the parent prints
"isel-from-cache (H of M fns)". Coarseness held honestly: an
edit that moves the pruned fn order misses the isel cache whole
(the namespace digest moved) — correct, narrow only if
measurement demands. One worker defect closed in review before
it could bite: a zero-length fragment was dropped by a len>0
ship gate — the shipped flag replaced it (an empty fragment is
legal and must ride).

Proofs: battery_irser 5/5 (the fence's own row: round-trip,
rebuild byte-identical, rot refused at head/body/tail, the
EMPTY body legal — the asm record's own edge), battery_inc
6/6, inc-pair GREEN with the harness grepping isel-from-cache
on the hit column (10/10 riding; the edit column narrows to
exactly the edited fn, 9/10), and the self-tree pair at 2525
items: cold 248s == mint 255s == hit 36s == noscar 90s
BYTES-IDENTICAL x4 — the hit road now rides warm + records +
sidecars + isel fragments whole (2525/2525/2525/2687), the
TIMING ROW: 75s → 36s (-39s, the isel+macho share 49s →
~10s; 6.9x over cold). The store's composition at tree scale:
2687 asm + 2525 rec + 2525 rw + the warm + the manifest.
INC_VTAG 8160757949104947909; the child re-minted (wasmtime
lane).

### Session 99 (2026-10-29, evening): I-4 cut 1 — THE REWRITES CACHE (the sidecar record, rw_<key>)

The tail arc's first cut, landed from the previous session's
uncommitted draft after review found THREE defects and closed
them: (1) THE SEAT HOLE — the sidecar is the store's one
seat-shaped artifact (the mac seat's post-rewrite form; the
linux roads never run the print rewrite, so riding mac-minted
fns there would silently diverge from the linux cold road), but
the read gate in inc_frag_try did not know the seat — the sidecar
key now folds a SEAT byte and the read is mac-gated
(inc_frag_try grew the mac parameter; a non-mac seat never
consults rw_* at all); (2) a print call whose arg0 is not a
register was SILENTLY skipped in the patch loop (consuming its
literal without patching the offset) — the fixup law makes that
impossible, so it is now a loud refusal, never half a patched
fn; (3) the draft's INC_VTAG did not follow the pre-write model
(the tool over the final tree with the constant at its prior
value) — recomputed, and the law itself re-verified against
HEAD before use. The shape as landed: the record's content key
+ seat byte addresses a SEPARATE sidecar file (rw_<hex>) — the
item's POST-REWRITE fns plus its per-call print-literal sequence
(own fnv fence; the read belt is fence-clean + fn-count ==
fragment count; a refusal is NOT a miss — the item rides the
live chain whose miss branch re-mints the sidecar, self-healing);
the parent's interleave rides a hit's fns whole, PATCHING the
mac.print pool offsets from the re-derived pool (two passes: the
calls' arg regs in the collection's own encounter order, then
the defining Const insts — never the call args, the isel's
register-arg law); misses run the live chain per slice with the
pool CONTINUING (the fused walk's own first-use order), then
mint. The cold/sequential road keeps the fused chain verbatim.
native_mac_print_rewrite grew the threaded form _w (the pool +
per-fn literal collection threaded out; the old form wraps it),
and MacPool/mac_pool_off went pub for the par road.

Proofs (the doc's own list, all green): battery_irser 4/4 (the
new codec row: build → scan → rebuild byte-identical, the fence
refusing rot), battery_inc 6/6 (the new read-belt row: the ride,
the rot-refuses-silently arm, the count-drift arm, the seat-gate
arm, the store left coherent), inc-pair GREEN x18-byte with the
harness now grepping "rewrite-from-cache" on the hit + edit
columns (hash_law 21/21 hit, 20/21 on the edit — exactly the
edited item re-rewrites; shape/sig narrow 22/24; addfn rides
dead; ginst 24/24), and the self-tree pair at 2523 items: cold
257s == mint 240s == hit 75s == noscar 89s BYTES-IDENTICAL x4 —
the noscar column (records hit, sidecars erased, the full live
rewrite) is the byte law over a FULL rewriting warm road, and
the TIMING ROW isolates the sidecar's saving at 14s (89 → 75,
16% of the warm road; 3.4x over cold). The batteries' proof lane
re-learned: gate's `./build/rho test` (boot engine under
RHO_FUEL=68719476736) — the native child's own test verb OOMs
the interpreted battery against the 2GiB window (the HEAD probe
proved it pre-existing, not the new row's weight). The child
re-minted through the wasmtime lane (vtag
5558529359642052571). The tracked tests/*.mac-arm64 fixtures
stood UNCHANGED through every column — the byte law across
landings, visible in git status.

### Session 98 (2026-10-29, early, II): I-3 cut 2b — THE PER-ITEM STATE PINS + THE REBASE (the additions class comes home)

Cut 2a's interface fold, examined cold, regressed the ADDITION
classes: any new fn, struct or enum ANYWHERE moved the
whole-global digest and missed the store whole — the old key-set
digest had kept those hits (an unreached addition moves no
registry key). The fix is the doc's own promised narrowing,
landed whole: the KEY keeps only the COARSE global fold
(const/use/trait/static/extern extents — the decls whose
consults leave no per-item trace), and the per-item state rides
the RECORD, verified against the live tables at read — tag 8's
inheritance rows grow mint-time CONTENT digests and the belt
becomes key-present + content-match + REBASE (the site's id
REWRITTEN to the live position; ids are position, never
identity); a new tag 9 carries the CONSULT rows (every layout
and enum-row the lower read without registering, logged by
layout_of/elayout_of into ls.consults — the one value threaded
through every consult site, cleared at each item's lower entry,
never riding an artifact); a new tag 10 carries the CALLEE rows
(every Call/FnRef/CloRef target's rendered signature through
inc_cal_map — every fn, method, prelude fn and monomorphized
clone under its ir_fn_name; runtime seats k.*/ext:*/the
prelude's bare helpers mint an empty sig and ride the version
tag — the first flight refused them until the rule found its
law: graph names always carry their module's .rho, runtime
names never do). Effects: a new lazy key (class two) and a new
ginst (class three) REBASE — untouched items hit; a
struct-content edit misses only its consultors; a callee
signature edit misses only its callers; an added fn or struct
misses nothing that did not touch it. The tree-scale flight's
own find, invisible at fixture scale: the row-lane path
consults enum instances through a SCRATCH es whose seats never
land (prelude Result/Option — 1014 items refused on the first
flight, the debug-mint method printed the exact keys); the
absent-with-zero consult row rides the version tag and the
coarse fold keeps EnumDecl extents (enum edits stay whole-store
misses — the one class returned to whole-global, honestly).
Proofs: battery_inc 5/5
(the rebase matrix grows the heal arm — a drift verifies AND
the id rewrites in place, a content drift still refuses),
battery_irser 3/3 (tags 9/10 round-trip, the rebuild
byte-identical), inc-pair GREEN over the re-minted child
(2679 fns) with the interface columns now asserting PARTIAL
hits — the shape edit hits 20 of 22, exactly main and mk, S's
consultors — and a NEW addfn column proving the regression
closed (an unreached fn added to the used module: the store
keeps its hits, the artifact's bytes stand, the pruner drops
the dead fn). The self-tree pair re-flown at tree scale. Two
finds on the way: the inc-pair harness grepped the COLD
rebuild's stderr for the EDITED build's hit line (the
snapshot law — save the column's own stderr before the next
build overwrites it); and the widening of elayout_of's ls to
mut cascaded through the lower's elay chains (mechanical,
compile-error-driven — the consult push is the first ls
mutation on the enum side).

### Session 98 (2026-10-29, early): I-3 cut 2a — THE STATE KEY'S OWN THREE HOLES, probed red and closed green

Probing cut 1's gate with CROSS-MODULE edits (the edit column had
only ever edited a fn body in the entry file) found three live
stale-hit classes, all one root: the per-item key's table-state
component was a KEY-SET digest and layout keys are NOMINAL
(home.path + "." + name), while the sdig covers fn extents only —
every non-fn fact a lower consults across modules was unpinned.
THE PROBES (each through the then-parked child, cold/mint/hit/
edit/cold): a struct field-ORDER edit in the used module (every
fn's source identical, every registry key set held) served every
fragment stale — the artifact CRASHED at the release walk
(SIGSEGV, rc 139: the fragments stored the old field offsets,
today's walker released the new ones); a CONST value edit served
the caller stale — it printed the OLD folded value (6 for 7); a
CALLEE SIGNATURE edit (i64→i32 param/ret) hit 21 of 22 — the
caller's call lanes rode the old ABI against the re-lowered
callee. THE FIX, one law in two folds under inc_state_digest:
(1) THE CONTENT-ADDRESSING LAW — the tables digest folds every
layout ENTRY's offs/ftys/size (field offsets embed into IR,
managed or not), every walker's content + walk acts + drop-hook
name, each cmp key's PLAN, the slice-elem rendered keys, the
enum rows — computed only at sites that see the symmetric warm's
one construction, so mint and hit fold identical bytes and any
content edit misses the whole store; (2) THE INTERFACE DIGEST —
every fn and impl method's owner + name + rendered signature
(render(fn_type_of), newly re-exported through check), each
impl's trait path + target + targs + derived flag, and every
other decl's EXTENT TEXT head-to-next-sibling (consts carry
their initializer, uses their binding list; fn bodies NEVER
ride, so the single-fn-body edit loop keeps its one-item miss).
The prelude folds nothing (the vtag owns it); one module file at
a time through the SrcCache law. Proofs: battery_inc 5/5,
battery_irser 3/3, inc-pair GREEN with THREE NEW STANDING
COLUMNS (tests/inc/: shape/const/sig — each cold/mint/hit
byte-identical, the edit IN PLACE trap-restored, the edited
incremental == the cold rebuild, != the unedited artifact, and
exec clean printing the edited tree's output) over the re-minted
child (2645 fns, wasmtime lane). Two harness finds closed on the
way: inc-pair's run_child ended in `cat`, swallowing the child's
rc (a panicked column read green — the session-97 law re-applied,
`return "$RC"` now); and the fresh column caught the fixture
shape early (a bare `use cval;` path-access to a const refuses —
the item-import form `use cval.K;` is the seat). INC_VTAG
6775945299312708746. Honest residue, registered in
incremental.md: the store now misses WHOLE on these edits —
sound but coarse; the per-item narrowing (the tag-8 REBASE +
per-row content pins) is cut 2's own remaining work.

### Session 95 (2026-10-27, night): the flip's first full compile — the ARM-EDGE ORDER defect, mint #3's death and the 0.76s repro

The wave-2 gate flip (`if park2 > 0`, par.rho's isel dispatch) was
fixture-proven but never WHOLE-compiled: fixtures don't compile
par.rho, and pre-flip the `if false &&` constant-fold removed the
expression subtree before isel ever saw it — the flip's own shape
had zero compile mileage. The first two builders to attempt it
refused identically:

- the build/ring parked child (Oct 26 vintage, no PARK line in its
  parser) died at `isel_arm64: a block edge must move a row whole
  (reg 8151 -> param 8069)` — first blamed on vintage (it predates
  the split-frame and A-class commits), then
- the 0.76s BOOT-INTERPRETED repro proved TODAY's compiler refuses
  the same shape: `let r: Result[[]u8, string] = if c { fb = true;
  produce_row } else { produce_row };` — mint #3 (2h27m into its
  lower phase) was doomed to die at isel on the same fn and was
  killed to save the hour.

THE DEFECT (ir/lower.rho, low_if + low_arm): the join block's
PARAM order is carried-names-first (carry_params runs before the
value param is seated — a 1-lane i64 param for every name assigned
inside an arm), value-last; low_arm fed the edge VALUE-first,
carried-after — with both present, the row value landed on a
1-lane carried param and the isel's row-whole edge law
(iselh.rho:3134 `term_edge_pair_ok`, pinned white-box in
battery_native rows 1509/1517) refused the width mismatch. The
trigger needs all three of: a row-typed if-EXPRESSION value, a
side-effect statement in the producing arm (the statement makes
the assigned name carried — without it the join has no extra
param and the single value edge is aligned), and a non-comptime
cond (comptime_bool folds the if inline — no join at all; this
masked the shape in every small fixture). low_match was audited
and is CLEAN (its value param seats before carry_params, both
sides consistent — the mirror that exposed low_if as the lone
defect).

THE FIX: low_arm feeds the edge carried-first, value-last —
matching the join's own param order (the missing-else path's
carried-only args stay prefix-aligned exactly as before; the
want-without-else shape remains checker-forbidden). Proofs: the
red/green ladder on /tmp probes (edge1 = the flip's exact shape,
edge8/9 the isolated pair — non-comptime cond with/without the
side effect; red re-proven by stashing the fix, green with it);
tests/ir/native102.rho lands the shape as the standing fixture
(all four roads build, mac execs 0 — the fallback flag's 108 mark
rides the carried param); battery_native +1 row (145); canary
BYTE-IDENTICAL (the fix is provably additive — every previously
accepted program had aligned edges, the misordered IR was always
isel-refused, and the wasm road walks the AST so it never saw
the join); battery_ir 10/10, battery_irser 1/1 unchanged.

Method notes for the ledger: (1) a parked child's VINTAGE bounds
what it can compile — the request-channel PARK line postdates the
build/ring child, and "refused" there says nothing about today's
compiler until the same shape is probed through boot (0.76s, the
sandbox-cwd channel method); (2) the flip's proof obligation was
always the SELF-build, which is why mint #4 (RHO_FUEL=2^42 — the
fuel gate killed mint #4's first attempt in seconds) rides the
fixed tree; (3) interpreted-mint failures are informative, not
wasted — mint #3's doomed hour bought the isolation of a real
language defect no wasm-road test could ever see.

### Session 95 (2026-10-27, night): the release-side transfer class CLOSED no-go — the 85% histogram's own decomposition

The elision histogram's named next class (85% uncut = unpaired
scope-exit releases -> ownership-transfer analysis) was built,
measured, and honestly retired in one arc. THE LAW: reads always
retain (low_path), so a bind's +1 never moves to a consumer; the
only transfer seats are call args/params, the return tail, field
stores, and GSet's retained rhs — the fn-value receiver is a
BORROW by law, killing the largest idiom from the class. THE
MASS (119 fixtures, 293 fns, 5,271 RC ops dumped): the transfer-
dead pairs number NINE (~0.4% of uncut) — the 85% decomposes
instead into ~50% retain-dst temps whose elision windows broke on
SIBLING retains (679 receiver/element borrows — the enclosing-
object pin analysis is the real next class) and ~50% owns-def
scope deaths that are LEGITIMATE, never transfer-dead (the
caller-side interprocedural pair analysis is their only road).
THE PROTOTYPE (RC_XFER_RET, const flag, default OFF): correct on
the whole corpus — fires on exactly the 4 predicted fns, +8 ops,
all artifacts byte-identical, batteries green — and is NOT
landing: ~0.2% of uncut releases sits far below the measured
neutral floor. Banked: build/rc-bank/ (report + diff), the
prototype commit rides the rcwt worktree (91fc264, durable in
.git). The negative result is the deliverable: it redirects the
RC campaign to the two named real classes with their risks
pre-assessed.

### Session 95 (2026-10-28, early hours): THE BOOTSTRAP LADDER — the 3h mint demoted to audit path, and the chain that closed wave-2

THE WASMTIME FIRST-MINT (the session-85 experiment finally flown):
boot compiles the compiler to wasm in ONE SECOND (2.2MB module,
C speed), wasmtime JITs it, and the FULL native self-build (2501
fns, sequential — the wasm road has no fork) runs in 4:16 —
**42x under the 3h interpreted mint**. tools/bootstrap.sh lands
the ladder as law: parked child -> wasmtime first-mint ->
interpreted mint (audit only, zero-tools from-zero). A fresh
machine is ~5.5 minutes to a parked toolchain: make (1 min) +
build (1s) + wasmtime (4:16) + park.

THE CHAIN (child7 := the wasmtime-minted child, today's sources
whole): fixture pair BYTE-EQUAL + exec; full par (wave-1+2)
206s exit 0 — the flip's fork-isel road runs the whole tree;
full seq 717s; **THE WAVE-2 BYTE LAW: ZERO DIFF** (PARK:4 ==
PARK:0); gen-3 PARKED to build/ring (the pre-wave2 child kept
beside it). All three timings rode a machine sharing a core with
mint #4 — honest contention, stated. The flip's whole-tree
compile now holds across THREE provenances: the wasmtime-minted
child (this chain), the boot-interpreted mint #4 (in flight,
past lower+rewrites at press time), and the lower fix's own
red/green ladder. When mint #4 lands its child must be
byte-identical to the wasmtime child (same sources, same compiler
logic, hosts differ) — the cross-host parity check the byte law
predicts; a diff there is a finding, not a nuisance.

### Session 95 (2026-10-28, ~01:40): CUT B'S E2E GREEN — and THE GENERATION-LAG LAW

The native run lane's end-to-end proof ran against a child minted
through the wasmtime lane from the landing tree: the fixture
executed THROUGH THE CHILD'S RUN VERB on the native row (dispatch
stderr: 'run: native mac-arm64 via macho (signing: ad-hoc self
(in-writer))'), under env -i PATH=/nonexistent — no tool could
have been invoked; the exit code 42 and stdout both relayed; the
content-addressed run-cache cell (sha256-16 of the source)
exists, codesign -v VERIFIES it (the external tool verifies
only), and it execs to 42 standalone. The script's own set -e
killed it at the child's rc=42 — patched in the banked copy
(build/natrun-bank/e2e_cutB.sh); the manual assertions completed
the ladder.

THE GENERATION-LAG LAW (the gen-4 lesson): a child's EMISSION
LOGIC comes from the BUILDING compiler's vintage, not the target
sources' — gen-3 (pre-NATRUN) building today's sources produced
a gen-4 with NO exec seats (run_host probed -1, the run lane
silently fell back to the VM — exit codes identical, only the
missing dispatch line and run-cache told the truth). The toolchain
ladder therefore advances one generation per hop: a new backend
feature reaches the parked child only when a NATRUN-era compiler
builds it (the wasmtime lane or a boot mint — both interpret
TODAY's sources; the parked child alone lags one behind).

### Session 95 (2026-10-28, 03:4x): mint #4's fuel death — the audit path's own fuel law

mint #4 (boot-interpreted, 2^42 fuel, the fixed tree) died at
~5h with 'wasm trap: instruction budget exhausted' — inside the
isel tail, the one segment no prior mint had ever reached (mint
#3 was killed at lower; #1/#2 died at 30min) — so its duration
was uncharted and the 2^42 estimate inherited the blind spot.
Loss contained: the wave-2 proof had already closed through the
wasmtime child (the chain, gen-3 parked, the commits landed);
mint #4's only remaining value was the full-tree cross-host
parity, which the fixture scale now carries: **zz_pareq and
native102 built through BOTH hosts — boot's interpreted self
road and the wasmtime module road — byte-identical artifacts**
(same compiler sources, same logic, hosts differ; the parity law
holds at every scale testable tonight). THE FUEL LAW: the audit
path rides 2^46 (64x the burn observed before death), stated in
tools/bootstrap.sh with the measurement — bump again if an
audit ever traps there. The interpreted self-build's true total
cost stands at >5h: the audit path's price, never the
bootstrap's.

### Session 95 (2026-10-28, morning): the RC campaign's fn-local road closes — the pin class refuted by its own law

The second named real class (the enclosing-object pin analysis, the
679 sibling-broken borrows) closed NO-GO with the mass decomposing
under the law: 684 of 686 are read-into-TRANSFER temps (reads
whose +1 legitimately MOVES into field stores or call args — real
ownership, uncuttable fn-locally; receivers ARE transfers by
lower.rho:6182-6197, elements are owns-defs), leaving 2 borrows —
pin yield +2 ops = 0.05% of uncut, ~42 ops of the self tree's
~81k RT band. The naive sibling admission REGRESSES (−6); the
bounded-scan guard is load-bearing (an unbounded body re-walk is
unsound — the crossing-window splice, demonstrated); the +38 body-
re-walk lever is named but not prototyped. The prototype
(RC_PIN_ELIDE, flag-off commit 8041099 in /tmp/rcpinwt) fires in
exactly two fns, +12 calls, all 22 artifacts exec-identical,
batteries green — and does not land. VERDICT: the fn-local road
is EXHAUSTED; the interprocedural class (CalleeSig consume-vs-
borrow table, field-store pairing, all-exit-arm proofs — spec'd
whole in build/rcpin-bank/REPORT.md) is the RC campaign's only
remaining road, an arc of its own.

### Session 96 (2026-10-28 evening): I-2 THE TABLE REPLAY lands — the warm wave's read cut, and the seat law it forced

The second speed-arc cut (incremental.md §6): the par build's warm
pass — a second FULL lower whose only product is the four delta
streams — now replays CACHED streams on a gated hit, and the real
lower still runs whole. The mint: `build/inc/warm` (the manifest's
own fence law around schema 1 — VTAG, road, stride, item count,
THE GRAPH DIGEST over every module's path + file digest in
g.modules order, the warm digest the streams rebuild — then per
ordinal the wave's four segments verbatim, the trailer). The read:
`inc_warm_try` gates every header field, decodes the streams, and
the caller replays them through THE SAME `par_warm_replay` — the
block extracted from the two inline copies the symmetric warm
landed (one seat for both roads now; the extraction is the
refactor this cut owed the tree, and the format law went structural
with it: the delta-row codecs live once in irser.rho, the wave
writer, the warm reader, the store builder and the store scanner
all calling them). The belt: a hit whose rebuilt tables drift from
the stored warm digest REFUSES LOUDLY (a gated drift is an
implementation bug, never a miss). The knob: `INC:0` on the
selfcli request pins the warm-lower road (the pair's cold column).

**THE SEAT LAW (the cut's own find)**: the cache rides fork-capable
seats only (`inc_fork_ok` — one probe fork). The interpreted and
wasmtime seats' `native_fork` is the stub; their park=0 road has
ALWAYS silently fallen back to the COLD sequential lower (the
symmetric warm never ran there), and their artifacts are the cold
tables' bytes — pinned nowhere but honest. Probing the find:
hash_law built interp(cold) vs native(warm) DIVERGES (char 20586,
the checker-re-entry class — the eleven divergences live on any
lazy-registration fixture); letting a stub seat read a native
store would flip its tables cold→warm and MOVE its bytes. The
gate makes that unrepresentable: no fork, no store.

**The witness law the battery taught**: the production roads never
lower against the live warm walk's tables — BOTH roads replay the
streams, and the replay's kind-1 instance REBUILDS carry nested
registrations (a cmp key can seat at an earlier ordinal than its
delta rode: same set, table-local order). The replay digest, not
the live digest, is the warm state; I-2's battery row (3/3 in
battery_irser) mints the streams, takes the REPLAY digest as the
witness, and proves the store's read replays to exactly it — plus
the negative ladder: wrong stride, drifted graph (the same tree
rooted at another path), corrupt body byte, truncated tail, empty
store — every one a silent miss. tools/inc-pair.sh carries the
native-seat E2E (three builds per fixture: INC:0 / mint / hit, all
byte-identical, the hit printing `warm-from-cache`; plus the
stride gate — a park=0 build never reads a park=4 store).

**THE TIMING ROW** (the fresh child, the whole self tree,
PARK:4, three builds): warm-lower 210s / mint 214s / **hit 174s**,
all three children BYTE-IDENTICAL. The hit deletes the warm wave
— a parallel lower, ~36-40s of wall (~19%) — and that is the
honest ceiling of the whole-graph gate: an edit anywhere misses
(the graph digest) and re-warms; narrowing the warm gate to the
changed surface is I-3's rebase work, and the tail (rewrites,
isel, write) is I-4's. Foundation cut, measured.

Recorded not fixed: I-1's omission note named per-item closure
digests for I-2; they move to I-3's key work — no reader exists
until records are read, and the warm gate's whole-graph digest is
strictly stronger for everything I-2 reads. The parw0/parw1 wave
files accumulate in build/ untidied (io has no remove seat) — a
hygiene row for its own cut. INC_VTAG 1789749135945244355 (96
files); the canary re-pinned in-landing (the compiler's own bytes
moved with the sources).

### Session 96 (2026-10-28 evening, II): N1.d1 PANIC BACKTRACE lands — the banked delivery integrated over I-2

The session-95 agent's banked row (built in /tmp/panicwt on the
pre-I-1 base, /tmp/panic-report) applied to the I-2 tree TEXTUALLY
CLEAN (the promised disjoint regions held — par.rho's tail and
driver's build fn against I-2's warm sections), re-verified whole
at integration: selftest 2277/0, battery_native 151/151 (the
re-measured pins hold — I-1/I-2 moved no native bytes, so the
agent's numbers carried straight over), battery_macho 24/24,
battery_irser 3/3, ir/front/stmt green, the CANARY byte-identical
(the row touches native backends only; the wasm road never sees
it), and the E2E re-flown: panicbt built through the interpreted
road, exit 101, the header + fp-chain walk resolving l11..main
through the runtime symtab, text deterministic across runs, the
build byte-deterministic.

The surface: the runtime symtab (module tail, both writers — the
macho LC_SYMTAB twin inside the ad-hoc signature's hash band, the
ELF section-header twin), the panic runtime (k.sigaction, rt.panic,
rt.sig, rt.btw — every image carries them), the unified trap seqs
(raw message + call rt.panic — the OS split retired), the
SIGILL/SIGTRAP handler for the unreachable traps, and THE FP-CHAIN
LAW (arm64): every isel'd fn's frame grows the x29 pair at its top
— every native artifact's bytes moved (native102.mac-arm64
re-pinned: same 49152, differing from char 217).

Integration riders: the delivery's five files sat off the boot-fmt
fixpoint (elf, rt_amd64, rt_arm64, battery_native + parasm — the
last a PRE-EXISTING drift the tier-B glob never covered, backends/
native escaping both `*/*.rho` tiers); all formatted to fixpoint.
INC_VTAG 7386590184484335154 (the store's law: the compiler's
sources moved). The ring's parked child is one vintage stale —
re-parked at landing; leg 15's divergence check owns the next drift.

### Session 96 (Oct 28 evening, III): the panic row's own integration find — THE LINKEDIT UNDERSIZE (large images died at the signature check)

The integrated row's one real defect, found the moment the
self-build child was re-parked: the child (10.5MB, ~2,600 symtab
rows ≈ 150KB of symbols) died instantly at exec — SIGKILL — and
`codesign -v` said "failed strict validation". THE CAUSE: le_len
(the __LINKEDIT segment's declared size, and the LC_CODE_SIGNATURE
datasize's base) was computed as align16K(16 + sb_len) — the
function-starts blob plus the superblob — a form that predates the
symbol seat and NEVER COUNTED the symtab + strtab between them:
sig_off landed past the declared segment end, the datasize went
negative (u32 wrap: 4294849888), and the kernel refused the image.
Small images fit inside the 16KiB rounding slack — the delivery's
48KB panicbt E2E passed, every battery row passed, and the defect
sat waiting for the first symbol-heavy build. THE FIX (one line,
macho.rho): le_len = align16K((sig_off − le_off) + sb_len) — the
segment spans everything it actually contains. Verified: the
re-minted child codesign-VALID, execs, builds native102 byte-equal
to the re-measured pin; panicbt through the child's own road
prints the same backtrace; inc-pair GREEN whole; battery_macho
24/24 and every small image BYTE-IDENTICAL (the 16K slack absorbed
them before and after); native102's pin unmoved. INC_VTAG
337153159437296043. The delivery's report never ran codesign on a
panic-vintage image — the acceptance for any future writer change
grows a codesign row at scale (registered below).

### Session 97 (2026-10-28 late): I-3 cut 1 — THE LOWER SKIP lands (fragments from the store, the inheritance belt)

The wave-1 lower gains its read cut. `inc_frag_try` (par.rho, the
fork-capable seat + the par road alone) resolves each item's content
key — name + source digest + `INC_VTAG` + the warm digest — against
`build/inc/manifest` (the I-1 mint's own fence: body length + body
fnv), reads the record, checks its whole-record fnv against the
manifest row's `rsum`, decodes it with `inc_rec_scan`, and runs the
new **`inc_inh_check`** (irser.rho): the tag-8 inheritance list
re-zipped against the decoded fragment site by site, every inherited
stamp's key looked up in the LIVE tables at its positional id, and
every worker-local id required to be covered by the record's own
deltas (the raw-id hazard named and closed). A hit fills the wave's
slots in place of lowering — the skip mask rides `par_wave1` (the
workers never see a cached ordinal; an all-hit build forks nothing)
and the row carries into the re-mint. Every refusal is a silent
miss (THE MISS-BY-DEFAULT LAW): drifted warm digest, stale row,
rotten checksum, corrupt manifest fence, inheritance drift.

Cut 1 is deliberately WITHOUT the tag-8 rebase: under the symmetric
warm the tables are seated before any wave-1 item lowers, so a hit's
ids are inherited ids and the digest in the key already pins the
state — the inheritance check is the belt that proves it per site.
A warm-key-set change still misses the tail whole (the key's warm
element); narrowing that is cut 2's rebase work, as designed.

Proofs landed: `battery_inc.rho` (split into its own file — the
single-block proof measured past the interpreter's per-block shape
ceiling, the panic riding an early call far from its cause; and the
blocks run in no dependable order, so every consumer block mints
the store itself through the shared witness/wave-1 helpers) — 5/5:
the wave-1 mint's own shape (a witness walk, a fresh warm rebuild,
a second walk against THOSE tables — the worker's exact context;
minting from the witness's grown tables was the first find: the
bases classify inherited vs local, and the reader's rebuilt bases
disagree with the walker's grown ones — "inh kind at HashStep"),
the gated read (every item hits, the skip mask all ones, the last
ordinal's decoded fragment re-serializes to a fresh lower's bytes),
the refusal arms (drift → 0 hits; a rotten checksum → exactly its
item misses and the healed record hits again; a corrupt manifest
fence → the whole-store miss), and the inc_inh_check unit matrix
(kind, id drift, absent key, uncovered local seat, leftover rows,
the cmp shape). `tools/inc-pair.sh` grows the record-hit line (the
second default build must print `lower-from-cache`) and the
single-fn-edit column: a body literal tweaked in a COPY of the
fixture — the edited tree's incremental build (every record hits
but the edited item's, the warm re-runs under the moved graph
digest) must equal the cold INC:0 rebuild byte-for-byte, and must
DIFFER from the unedited artifact (the harness proves itself).
Two interpreter finds on the way, both now law: `eprintf` takes
`string` variadics — an i64 in the second seat checks clean and
panics at the format walk ("index out of bounds", placeholder vs
argument count — `format` enforces it at check, `eprintf` cannot);
and a `let _ =` rebinding in one scope is a double declaration.

THE EXTENT LAW (the edit column's own catch, fixed in the same
landing): a decl node's span is its HEAD TOKEN — the parser's
spans are start marks, never extents — so I-1's source digest,
hashing the span text, hashed two constant bytes and was blind to
EVERY body edit: the edit column's incremental build happily
served the stale fragment (byte-equal to the unedited artifact,
the cold rebuild the honest witness). `inc_src_digest` now hashes
the decl's whole EXTENT — head token to the next sibling
declaration's head (the next method of the owning impl for
methods, the next top-level decl otherwise, the file's end last):
over-broad is sound (a neighbor's edit invalidates), under-broad
never again. The harness law it forced: the edit must ride IN
PLACE at the fixture's own path (the record key embeds the module
path — a copy at another path is a different graph whole, every
key misses), a trap restoring on every exit path.

### Session 97 (2026-10-29, early): the self-tree pair's first flight — the mint OOMs at the window wall, and the one-entry file cache

The I-3 proof ladder's self-tree run (zz_selfcli through the parked
child: INC:0 / mint / hit / single-fn-edit) caught its own find on
the first flight: the MINT column died at the isel tail —
`panic: out of memory` inside `Asm.finish_branches` under
`entry_stub_arm64_mac` — while the cold INC:0 column built clean
at 124s. The culprit was I-3's own read path:
`inc_src_digest` re-read the item's WHOLE MODULE FILE per item
(par_items walks modules contiguously — lower.rho's ~600 items
each re-read its ~460KB), and the churn (~500MB across the
2642-item tree) pushed the resident tail over the 2GiB window
ceiling. THE ONE-ENTRY FILE CACHE: a `SrcCache { path, text }`
threaded through the digest and the mint (the last file serves
the run; a miss re-reads) — the struct rides rho's
reference-semantics out-param law, no module-level state. The
find also exposed the harness's own bug — `run_child` ended with
`cat`, swallowing the child's exit code (a panicked column read
as green, its artifact the PREVIOUS column's); the pair now
keeps the child's rc before the cat. The live log itself hit the
1,400-line soft cut at this landing — the pre-95 Fn2-arc record
moved VERBATIM to
`2026-10-24--10-27-fn2-arc-record.md` (byte-proven against the
pre-split file), indexed in `docs/status-log.md`.

### Session 97 (2026-10-29, early, II): the self-tree pair GREEN — I-3's proof ladder closes at tree scale

With the cache landed and the child re-minted (2643 fns), the
self-tree pair ran clean whole: the cold INC:0 column 229s; the
mint column HIT every record the cold column's own mint left
(2490 of 2490 — INC:0 mints records, only the warm read is
gated) at 142s, bytes identical; the full-hit column 84s
(warm-from-cache + lower-from-cache whole — 2.7x over cold),
bytes identical; and the single-fn edit column hit 2489 of 2490 —
EXACTLY the edited item re-lowered, the extent law precise at
tree scale — with the incremental artifact equal to the cold
rebuild of the edited tree and different from the unedited one.
Two harness finds closed on the way, both now law: the selfcli
request knobs are ONE PER LINE (the park parser accumulates
every digit on its line — a glued "PARK:4 INC:0" reads park=40
and drops the inc knob silently; a leading-space knob line is a
second path); and the pair runner must keep the child's rc
before its stderr cat. The store's own gates rode the find
honestly: the park=40 warm's stride-local streams differ from
park=4's, the shorter re-mint left a stale tail under the
no-trunc open, and the fence refused exactly as designed — the
debug path itself proof the miss-by-default law holds at tree
scale.

### Session 100 (2026-10-30, late): C-3 — the per-module gate, the ginst rebind, and THE MEMORY FIND

The commit's own pair re-flight (the C-2b-gate belt) DIED in the
hit column: every cache rode — ck-from-cache (66 modules),
warm, lower, rewrite, isel — and the parent panicked
OUT OF MEMORY in the entry stub's Asm.emit8, the artifact write
itself. The root: the whole-graph replay_rows scanned ALL the
records and held them across the dry-all and apply-all sweeps —
a resident record layer under the parent's emit tail, the
fragmentation find's own class now in the parent, riding the
razor-edged 2GiB window (the session's own flight had passed
the same road; the edge moved with machine state). THE LAW:
ONE RECORD AT A TIME — and that law IS C-3's shape. The gate
went PER-MODULE: each module's row compares independently
against the manifest; a hit reads one record, runs its own
dry/apply pair (a dry refusal rolls the registry back to the
module's mark — the dry-pushed clones die with the record that
pinned them — and the module cold-walks), and drops it; a miss
cold-walks exactly that module through check.check_module
(check_all's loop body extracted whole), whose collector mints
the fresh record so the store SELF-HEALS PER MODULE; the
manifest rewrites whole over today's rows only when something
missed. THE GINST REBIND landed with it: a ginst row records an
ENCOUNTER, and the replay derives mint-or-inherit against the
live registry — the whole-graph form's two false-miss refusals
(a mint row finding its seat taken; an inherit row finding no
seat) are gone, replaced by derivation, and a dep's body edit
that moves a mint across modules never false-misses a consumer.
CACHE_VER rides ck4. The battery's own debugging found two of
its own defects on the way (a 13-for-11 count on "ckt_dep.rho"
in a slice scan, and the clone-name convention get$i32 — the
root-first module order taught the rows: MAIN mints, the dep
inherits). Proofs: battery_ckcache 13/13 (granularity; rebind;
reversed rebind; the standing ten re-pinned — the gate row's
poison case now rides the mixed road and heals), the battery
set re-flown green, and the tree-scale pair re-flown — the hit
column riding ck-from-cache under the per-module road, passing
where the whole-graph form OOM'd.

### Session 101 (2026-10-30): C-2b-gate's review commit, C-3's landing, and THE CEILING MAP

The session opened on the uncommitted C-2b-gate: the full battery
set re-flown green first, then a review pass that tightened three
seams — the ckdigest verb now mints under the SAME fresh-key rows
as the build road (its post-walk write_records form deleted with
the law it violated; battery_ckcache's verb row pins a fresh gate
HITTING the verb's own store), a dry/apply divergence refuses the
build loudly instead of walking a half-stamped tree, and the pair
harness's cold-column comment states the INC:0 store independence
it actually pins. Landed as c900f3c.

C-3 flew next (f8bf7bf): the per-module gate + the ginst rebind,
forced into shape by the first pair death — the whole-graph
replay held ALL the records across its three sweeps and the hit
column OOM'd in the entry stub. ONE RECORD AT A TIME became the
law and the design: replay_rows is THE MIXED ROAD (each module's
row compares independently; a hit reads one record, dry/apply
pairs it, drops it; a dry refusal rolls the registry back to the
module's mark; a miss cold-walks exactly that module through
check.check_module — check_all's extracted loop body — minting
per-module, the store self-healing; the manifest rewrites whole
only when something missed); the ginst rows became ENCOUNTERS
whose mint-or-inherit is DERIVED against the live registry (the
two false-miss refusals of the whole-graph form are gone).
battery_ckcache 13/13 with the granularity, rebind and
reversed-rebind rows (root-first order taught them: MAIN mints,
the dep inherits; the debug flight found the battery's own
slice-count slip — 'ckt_dep.rho' is eleven bytes — and the clone
name convention get$i32).

The second pair death opened the real map: the hit column OOM'd
again, one phase later (asm_frag_merge). RSS curve measurement,
phase-aligned by timestamped stderr, named the stack: the COLD
road peaks 1.40GiB; the MINT road 1.23GiB; the ALL-MISS mixed
road (NO replay at all!) 1.79GiB — the inc cache's parent-side
IR decode (I-3's gate slot-fill, 2632 records) is a ~815MB
standing floor, the ck replay's marginal is ~240MB, and the mac
runtime's heap ceiling is 0x7F000000 ≈ 2.03GiB baked into every
child: any two of the three weights collide at tree scale, and
the ck cache pushed an already-heavy road over. The standing
child's own ckdigest verb served as the isolation probe (gate +
cold walk = 990MB).

C-3.1 (the ceiling cut, cheap seats first): the artifact merge's
exact reserve — Vec.reserve_exact (std) + Asm.reserve + the
wave-2 merge block that sizes ONE block from every fragment's
own leading byte count plus 1MiB of tail slack, before the tail
interleaves (byte-invisible: the content is identical, only the
doubling law's late ~24MiB ask with the old copy alive is gone)
— and the ginst seat scans went NUMERIC (gi_off_num; the
format-per-entry form built hundreds of thousands of transient
strings). The child re-minted (wasmtime lane) and THE HIT ROAD
PASSED: ck-from-cache (66 of 66 modules), peak 1.75GiB, ~290MB
of headroom under the ceiling. The pair re-flown whole behind
it. The registered next levers if the tree outgrows the window
again: the dry-pass undo-journal (halves the replay's
transients) or raising the ceiling itself (a kernel-constant
change; every artifact's bytes move, the whole ring re-flights).

### Session 101 (2026-10-30, later): C-4 cut 1 — the handshake's data seat + the edit-cycle timing row

The manifest grew the GINST-SEQUENCE DIGEST line (C-4's joint
handshake seat): name+owner+home+targs per registry entry in
growth order — the span offset deliberately does NOT ride (the
fixture's own probe caught it: a body edit one byte above idf's
decl shifts 258->259 without touching the instance; the class-3
gate cares about set and order, never the byte seat). The honest
note landed with it: the inc gate's class-3 compare already rides
the warm digest over tables that must be built anyway — the
line's value is the data seat for I-3's future rebase, not a
saving today. battery_ckcache 14/14 (determinism, the line, a
no-instance edit standing, a new instance moving — the row's own
debug found the checker's cross-module aggregate-targs limit on
idf[Vec[string]] and moved to Option[i64], the already-supported
shape).

tools/inc-tree-edit.sh joins the harness family — THE EDIT CYCLE
at tree scale: warm, a one-token body edit of the root's
split_lines (restored by trap), the timed cycle, and the cold
column over the edited tree with both stores wiped. FIRST FLIGHT
GREEN: ck 65 of 66 (exactly the root missing, re-minting,
everything else re-binding), lower 2636/2637 (the source-digest
key), the isel fragment HITTING (the cast folds to the same
constant — the IR-digest key — the caches differing by design),
bytes identical over the edit. THE ROW: warm 138s (a re-mint) /
cycle 80s / cold 208s — the edit cycle 2.6x over cold, and the
floor it names is the parent's ~815MB IR decode plus the artifact
write, not the check seat: the AST codec stays ungated.


### Session 101 (2026-10-30, the close): THE REGISTERED BOOT DEFECT CLOSED — the never-block match arm in a value seat

Reproduced in twenty lines (a let-position match whose arms only
return), root-caused to TWO seats, not one: (a) the MIXED shape
(a never-block arm beside a value arm) — emit_match's single-lane
arm path emits the block and leaves NOTHING where the outer block
declared the match's result lane; (b) the ALL-DIVERGING shape —
ck_match types every-arm-diverges matches as err and flags
diverges, the emitter takes the void path, and the CONSUMER (the
let's local.set) starves ("expected [i32] but got []"). The fix,
both seats in emit_enum.c: the arm with no tail block emits an
explicit UNREACHABLE (its stack goes polymorphic, the dead
cleanup/br after it validate, the arm's return already exited),
and the diverging value-seat match emits one unreachable AFTER its
block — for the consumer. The canary moved by EXACTLY ONE BYTE
(the seed's own describe fn carries the all-diverging shape — the
disassembly diff shows the single insertion at the match's end);
re-pinned per the deliberate-emission-change law (seed.wasm +
seed.sha256 in the same commit). The defect's fixture joins the
corpus (0xx_never_match_test.rho: all-div, mixed-div, mixed-val —
exit and stdout goldens, riding gate legs 2/5/6) and both probe
shapes validate + run correct under wasmtime. The SELF emitter's
twin of this seat (backends/wasm) is NOT covered by this cut —
the corpus rides boot's lanes; the self twin registers only if a
parity leg ever catches it. Proofs: selftest 2277/2277 (the
re-pinned canary green), tests 443/443, the whole battery set
re-flown green.


### Session 101 (2026-10-30, the bookends): N1.d1 marked landed, I-5 registered docs-first, and CUT 0 in the same breath

The TODO pass found N1.d1's checkbox unmarked — the row LANDED
in session 96 (the runtime symtab, the panic runtime, the
fp-chain law, the mac E2E whole); marked, with the open tail
named honestly (the ELF roads' live E2E rides the pending linux
box). C-3.1's ceiling map then became I-5's registration
(incremental.md §8, docs-first): the ~815MB parent-side IR
decode floor on the all-caches road, its four consumers (the id
remap, the isel, the emit tail, and — found scoping — THE
REACHABILITY BFS, the design's real center: ordered is built
from the Call/FnRef/CloRef edges of every fn's instructions, so
the manifest must carry edge lists), and the warm-digest
mint-identity law the whole cut rides. CUT 0 landed in the same
breath: the remap walk's no-op law — on a warm-digest hit a
cached ordinal's ids already are global, the per-inst walk is a
provable no-op, skipped whole (the delta replay stays; the maps
it feeds serve the later fresh ordinals' remaps).


### Session 102 (2026-10-30, the review pass): CUT 0 re-verified from a FRESH child, the block made fmt-canonical, the tag re-keyed

The review could not establish the parked child's vintage (the
vtag constant rides the child as movz/movk immediates — no byte
fingerprint), so the whole discipline re-flew from a child
RE-MINTED through the wasmtime lane over the CUT 0 tree
(4:16, codesign-valid): inc-pair GREEN whole (byte law x18 —
the warm/lower/rewrite/isel hit columns are CUT 0's own road),
the TREE-SCALE PAIR GREEN BESIDE IT — bytes identical x4, the
timing row cold 234s / mint 91s / hit 49s / noscar 103s (the hit
road 4.8x over cold, every cache riding whole: lower 2637/2637,
rewrite 2637/2637, isel 2838/2838) — battery_inc 6/6,
battery_ckcache 16/16 and the corpus 443/443 re-run green. One
hygiene find: the CUT 0 wrapper landed without re-indenting the
walk it wraps — legal (the gate's fmt law is the fixpoint
fmt(fmt(x)) == fmt(x), which held; the tree carries a pre-
existing paren drift at the rd_u32 fold the same way), but the
canonical form is the standing quality — the 86 lines
re-indented to fmt output (leading whitespace only, line count
identical, semantics untouched) and INC_VTAG re-keyed per the
recipe (the tag keys source BYTES; whitespace moves it).


### Session 102, the I-5 hour (2026-10-30, cuts 1-4a): four landings, two belt catches

CUT 1 (a76e06d) — the edge lists ride the manifest, the BFS
dual-source, and the ordn re-key law (the belt's first catch:
addfn edits shift ordinals; read-back rows re-key to the
CURRENT hit position at every read). CUT 2 (e1a6168) — the
composable asm key fnv(fdig‖namesdig‖VTAG‖seat) + the rows'
per-fn ser digests; the fdig belt ARMED ONLY on the warm
identity (the walkshift column's catch: id re-seats
legitimately move a record-hit fn's digest — the remap's own
work), rows refresh to today's off-warm. CUT 3 (30a78b8) — the
superseded decode skipped: a sidecar-hit ordinal's tag-1
payload is cursor-bumped whole (inc_rec_scan's decode 0, the
fn count through the nir out-param; the tag-8 belt rides the
sidecar's own id rows); the hit road's peak RSS measures
1.58GiB (every cache riding whole), down from C-3.1's 1.75GiB
map — the tag-1 share gone, the SIDECAR decode the floor's
remaining body. CUT 4a — the pool seat's row side: per-fn
BufLit lists (schema 4) + the rows-pool belt on every par
build — whose own first flight caught the pool pass's IN-PLACE
BufLit rewrite (the belt's live walks moved BEFORE the body
pool). Every cut: the full battery set + corpus + selftest
re-flown, the pair discipline whole from a fresh wasmtime-lane
child (inc-pair x18; tree-pair x4 with the timing row). CUT 4b
's design registered in §8 (the fdig fill moves past the pool
— the worker's ser is post-pool; the sidecar body skip;
row-seated stubs; on-demand decode on asm miss).

### Session 103 (2026-10-30, 22:18-): CUT 4a's review + landing

The standing 4a diff reviewed whole before landing. ONE find:
the tree's INC_VTAG was a STALE intermediate fold (a later edit
moved the bytes after the constant was cut) — the recipe
(tools/inc-vtag.sh, the pre-constant-edit convention verified
against CUT 3's own landing) re-keyed it. The verification
chain, all green: selftest 2277/2277, tests 443/443, the full
battery set 14/14 (irser 7/7 with the new lits round-trip row),
a fresh wasmtime-lane child minted over the tree (codesign
valid), inc-pair GREEN (byte law x18 — the rows-pool belt rode
every park=4 column without a drift), the tree-scale pair
(timing row in the commit). Next: CUT 4b-1 (fdig fill past the
pool pass, schema 5) per §8's registered design.

### Session 103 (cont., ~23:00): CUT 4b-1 — the fdig fill past the pool

The mint's row walk splits: edges+lits belts stay at the
wave-close seat (lits need pre-pool fns), the fdig fill + belt +
the manifest WRITE move past native_lower_pool (the worker's ser
is post-pool — the row must mint the same form). Rows fill by
name over first-occurrence maps (ordered for reached, funcs for
BFS-pruned fns); the belt keeps CUT 2's warm-identity arming.
Schema 5 (old manifests refuse whole); every literal-carrying
fn's asm key moves once — the store self-heals. The write-seat
law: a pool-refusing build mints no manifest.

### Session 103 (cont., ~00:00): CUT 4b-2 — the fragment-direct flip

The full-hit road never materializes item IR: the sidecar read
skip-scans bodies (rw_rec_scan_skip), row-stubs seat from the
manifest (name + takes_box flag), gated on the WARM identity
(edit roads keep the decode+rebase road). THE SCOPING FIND: the
eq/hash synth passes discover their used-index sets from insts
— stubs would shift the step tables; schema 6 rows carry the
per-fn flags + used EqStep/HashStep indices (minted at a
pre-synth capture), the _w variants pre-seed. The tramp road
merges live FnRefs with the rows' k.fnt$* edges; stubbed
targets' shapes ride the on-demand sidecar decode; the pool
flips to native_lower_pool_rows; wave-2 composes keys in the
parent, forks only misses (the full-hit road forks NOTHING),
and a stub miss decodes + replays (native_replay_stub) with
CUT 2's registered decode belt. The seq fallback refuses on
stub roads (it would isel stubs). Two batteries grew (skip-scan
+ replay rows).

### Session 104 (2026-10-31, 01:33-): the stray split_lines edit reviewed — reverted, the CRLF law pinned

The tree carried one uncommitted byte: zz_selfcli's split_lines
strip compared against 10 instead of 13 — a dead condition by
construction (a piece cut at the \n can never end in 10), so
every CRLF-written request would misparse whole (the verb
arrives "build\r", the driver refuses as unknown verb). Never a
lawful form in history (the tree-edit harness's needle wants
"== 13 {" exactly once — the stray edit broke that too);
reverted to f181751's landed bytes. The coverage hole the
incident exposed, closed: the strip had ZERO tests (every
in-tree writer ends lines \n), so
tools/selfcli_crlf_test.sh joins the harness family — the LF
baseline through the interpreted self road, then the same
request written \r\n whose artifact must be byte-identical and
exec 7; proven both directions (red on the stray edit, green
after the revert). Registered in development.md beside the
collision proof.

### Session 104 (cont., 01:50-): THE STORE-DIRECTORY LAW — the mints own their roots

Scoping the post-4b-2 hit road started it: a tree build over a
standing store printed 66 ck-miss lines and took the heal road —
build/ck was GONE, and nothing in the tree could re-create it.
THE FIND, three layers: (1) the compiler never mkdirs its store
roots — every store write is all-soft, so a missing directory
means a SILENTLY DEAD cache (the ck cache after every make
clean, which takes build/ck while keeping build/inc by name; the
inc cache on any tree built without make); the harnesses'
mkdir -p was the only thing keeping the caches alive; (2) the
battery's own comment admitted it — "the harness made it" —
and battery_ckcache run standalone on a clean tree DIES at its
first wipe row ("mkdir build/ck first"), a standing gate red
from C-2b; (3) check-cache.md §5 CLAIMED "make clean preserves
build/ck" — the Makefile's find never listed it. THE LAW: the
mints own their roots — replay_rows and mint_store mkdir
build/ck before any store write rides, and both par road gates
(the fork wave's and the seq road's) call one inc_store_root()
right after the seat probe for build/inc — EEXIST the
non-error, all-soft the tail, interpreted mkdir refuses by value
so nothing moves off the native seats. The gate pre-makes
build/ck at leg 2b (the interpreted battery's own harness
dependency, structural now); the Makefile joins ck under the
cache law with ring and inc. INC_VTAG re-keyed per the recipe.
PROOFS: selftest 2277/2277, tests 443/443, the full battery set
re-flown green (front 54/54, irser 9/9, inc 6/6, ckcache 16/16,
ir 10/10, stmt 50/50, wasm 27/27, macho 24/24, native 151/151,
selfrun family 29/24/10/24, kernel 2/2 — the native re-flight rode the gate's own fuel law: a default-budget run trips exactly the four razor-edge whole-source build rows, the battery's documented law, not a tree defect), the child re-minted
through the wasmtime lane over the landing tree (codesign
valid), inc-pair GREEN whole (byte law x18 + the NEW FRESH-ROOT
COLUMN: both roots wiped with no harness mkdir, the child mints
anyway, the second build hits every cache whole), and the
tree-scale payoff: rm -rf build/ck alone, build one self-mints
the store BY THE LAW, build two rides ck-from-cache 66 of 66 +
warm 2684 + lower/rewrite 2684/2684 + isel 2892/2892 — the
post-clean second build never rode the ck cache before this law.

### Session 104 (cont., 02:20-03:0x): THE STAMP SEAT INDEX — the check span's hidden quadratic, the hit road halved

Profiling the post-4b-2 hit road (macOS sample over the native
child, symbolized against its own symtab with the ASLR slide
corrected — the first pass forgot it and every bucket was
garbage; the second pass named the truth): the 50s full hit
carried ~36s in the check span, and 51-60% of the span's frames
sat in ONE function — ckcache.stamp_rows, the replay's
texprs/pins stamping walker, which scanned EVERY record row at
EVERY AST node (a string compare per row per node), O(nodes ×
rows) per module, twice (the dry/apply law), across 66 modules.
THE INDEX: rows_of_decl filters the module's rows to the decl
being walked — one O(rows) string scan per decl up front, the
per-node match a u32 offset compare, a row-less decl's body (the
common case) walks free; the seats list preserves ascending row
order (the same order the whole-table scan visited), the applied
mask and the never-seated refusal unchanged in law. MEASURED:
the same full hit rides 25s wall (2.0x), every cache whole (ck
66/66, warm/lower/rewrite 2685, isel 2893); the mint road
unchanged (~240s, its floor is the forked lower). The re-profile
re-ranks the levers, registered in check-cache.md §4: the
load/parse family is now the check span's biggest body (~44% of
the post-fix samples — try_base/resolve_use/load_module), so
C-4's parked AST codec half moves to the front of the queue; the
dry+apply doubling is now a memory lever first; the brood wait
is mint-road only. ALSO FOUND, registered in phase-n (N1.x's
record): the macho writer emits LC_LOAD_DYLINKER cmdsize 28 —
not a multiple of 8; dyld and codesign tolerate it, nm refuses
the binary whole, and lldb reads load commands before symbols
(N1.d2's seat). Proofs: selftest 2277/2277, tests 443/443, the
full battery set green (front 54/54, irser 9/9, inc 6/6,
ckcache 16/16, ir 10/10, stmt 50/50, wasm 27/27, macho 24/24,
native 151/151 on the gate's fuel, selfrun 29/29 + floor 24/24
+ opt 10/10 + tail 24/24, kernel 2/2), the child re-minted
through the wasmtime lane (codesign valid), inc-pair GREEN whole
(byte law x18 + the fresh-root column over the new child), the
tree-scale pair GREEN (bytes identical x4; TIMING ROW cold 278s / mint 80s / hit 25s / noscar 85s — the hit road 11.1x over cold, up from 4.1x at CUT 4b-2's landing). INC_VTAG re-keyed
per the recipe.

### Session 104 (cont., ~03:2x): THE DYLINKER ALIGNMENT LAW — the binary the toolchain can read

The registration landed in the same breath: macho_cmds' dylinker
seat wrote 12 header + 16 string bytes = cmdsize 28, off the
ABI's 8-byte grid — dyld and codesign tolerate it, nm refuses the
binary whole, lldb reads commands before symbols. THE FIX: the
string area pads to 20, cmdsize 32; text_off's page fixpoint is
unmoved (the table ends at 592, still pages below the 16384
seat). battery_macho re-pins the walk (sizes, sizeofcmds 560,
LC_MAIN 520) and grows the GENERAL law row — every load command
positive and 8-aligned, the walk landing exactly at 32 +
sizeofcmds. PROOF, the finding tool itself: the re-minted child
(through the wasmtime lane, codesign valid) symbolizes through
`nm` clean — ByteBuf.items and friends where "malformed object"
stood. Every native artifact's bytes moved 4 header bytes: the
INC_VTAG re-key carries the store, the byte laws are within-tree
as always, and the profiling loop that found the defect now runs
on binaries nm can name.

### Session 104 (cont., ~04:0x): THE PROBE CACHE — the load path read every facade once per use statement

The same-shape sweep after the stamp index (the lesson generalized:
find the per-element whole-cost hides) looked at the load span the
re-profile named — and modsys.readable() read the ENTIRE file to
test existence (the io surface has no stat), while the use-path
walk probes the same facade paths once per use statement: every
'use std.collections.…' re-read std/collections/lib.rho WHOLE and
discarded it — tens of MB per tree build. THE LAW: a probe's
answer is immutable within a build (the loader never writes
sources mid-build), so the Graph carries them (probes: Map[bool,
string]; readable_g at every g-in-scope site — try_base,
resolve_use, resolve_pub_use; the once-per-build seats
find_pkg_dir/std_base/the entry stay on the plain read).
MEASURED: the full hit 25s → 21s (the day's arc 50 → 21s, 2.4x),
every cache riding whole; the load span's remaining body is the
parse itself — C-4's AST codec half owns that seat from here.
Proofs: selftest 2277/2277, tests 443/443, the full battery set
green, inc-pair GREEN whole (byte law x18 + the fresh-root
column), the tree-scale pair re-flown (TIMING ROW cold 321s / mint 88s / hit 21s / noscar 123s — the hit road 15.3x over cold, the day's arc 4.1x -> 11.1x -> 15.3x), the child re-minted
(codesign valid). INC_VTAG re-keyed per the recipe.
