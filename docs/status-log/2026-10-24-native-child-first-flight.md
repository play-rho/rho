# Status log — 2026-10-31 … the N1.isl-lane close and the CUT 4 hunt (live)

**LIVE** — session 108 and later land here in ARRIVAL ORDER (the
append convention sessions 101+ actually used). Covers the
N1.isl-lane row's CUT 3 landing (the cmp registry's entries-image
law + the fork replays' live-table resolution) and the CUT 4 hunt
(the fork merge's unnamed-region growth). Sessions 101–107 moved
verbatim to
[2026-10-30--10-31-ck-isl-arc.md](2026-10-30--10-31-ck-isl-arc.md)
at the 2026-10-31 cut (the 1,400-line soft cap's approach, D1's
law).

Session log of the rho roadmap. The cut chain: born 2026-10-24 out
of [2026-10-21--10-22-n1x-native-close.md](2026-10-21--10-22-n1x-native-close.md);
sessions 98–100 cut to
[2026-10-29--10-31-ck-arc-98-100.md](2026-10-29--10-31-ck-arc-98-100.md)
on 2026-10-31 at the session-101 boundary; sessions 101–107 cut to
[2026-10-30--10-31-ck-isl-arc.md](2026-10-30--10-31-ck-isl-arc.md)
on 2026-10-31 at the session-108 boundary. The index is
[docs/status-log.md](../status-log.md); the roadmap index is
[TODO.md](../../TODO.md).


---


### Session 117 (2026-11-03 night): S1.3 CUT 1's self road LANDED whole — the port rebuilt seat-paired, the registered corruption never appeared, the JOIN POP LAW and a stale-vtag find fixed live

The tree opened clean at 5d2536a (the tower proven sound, the
hunt re-aimed at the port's own vreg-row discipline). The port
was REBUILT from the sited inventory in one session, landed
green: the walk (joinless per-variant diamonds, SlotGet's lane
bridge, ptr-lane kernel calls — no 2-lane dst by construction),
the pure guard (answered STRUCTURALLY: assign_es pre-registers
every enum layout before any fn lowers, so the key-only lookup
never misses and never registers — the registry-order root
cannot arise), all copy seats paired with their death seats (the
half-converted intermediate state is the LEAK direction —
verified live when the probe read drops=0 before D1 landed), the
scrutinee park on the widened KeepEnt (ety), and the JOIN POP
LAW (nkeeps retires at the match join — a pre-existing latent
double-release for stale peek keeps at every post-match
divergence). TWO LIVE FINDS fixed in the landing: the CLI
self road's first verification round mixed PRE-PORT warm inc
fragments into port builds (the un-rekeyed vtag; re-keyed
16797124669144770694 — the in-process battery road exposed the
contradiction), and with the fresh vtag the roads CONVERGE on
the probe fixture at boot's exact pin (66144). The corruption
canary never fired: enumstr2 reads `items 10 3` whole. TIERS:
selftest 2277/0; boot suite 465/465; floor re-host 25/25 (CLI,
fresh vtag) + the battery 33/33 (two new rows: the probe's self
pin + the enumstr2 canary); battery_ir 11/11, irgen 7/7, native
36/36, inc 8/8, ckcache 17/17; seed.self.wasm re-pinned once
(25188→25603, sha cacca9c8…, double-build deterministic),
seed.wasm holds. Compile-cost measured: json through the
interpreted self road 22.6s→34.3s (1.52x) — the thunk stays
registered for CUT 3. The full record lives in the W.weak row
(phase-w-production.md).


### Session 116 (2026-11-02 night): the irgen row flown — the dispatch tower proven sound under every inserted-block shape, the S1.3 hunt re-aimed at the port's vreg-row discipline

Opened clean (session 115 committed everything; the tree green at
81dcb27 with THE ROOT registered as the irgen's block-nesting
accountancy). The row's own flight: libs/compiler/battery_irgen.rho
— seven white-box rows over hand-built IrFuncs (gen through
gen_module, run on the in-process interpreter, values pinned): a
diamond threaded mid-chain into a match-style arm chain; a
22-block CFG with diamonds on every other arm (the 10→16 seam
class the corrupted fn rode); a loop back-edge through an appended
diamond; a diamond feeding a param'd header (the self-tail
rebind); a four-level tag-compare walk under a match arm with a
nested release diamond; early returns before a join; and a
byte-determinism row. ALL GREEN — and structurally they could not
have come out red: the tower's derivation is POSITION-UNIFORM
(loop_depth = n−bi per body, br_table arms 0..n at the head,
set_args per edge, nothing baked that an inserted block could
shift), so the registered mechanism (inserted blocks shifting a
pre-existing branch's depth or index) cannot occur in this irgen.

The re-flight's WAT evidence re-reads against the verdict: a
POSITIONAL diff of WATs whose bodies renumbered aligns different
bodies (the `const 5` vs `const 1` shift is the port's own
renumbered edge, both legal), while is[0] = the selector is the
CLOBBERED-VREG signature — the Buf2 dst row law's family (a lane
parked in the wrong slot of a multi-lane row, the neighbor vreg
holding the tag), not a CFG seam. REGISTERED in the W.weak row:
the re-flight hunts the port's own vreg-row discipline (the walk
helpers' emit_at sites over multi-lane rows) with dump-ir and a
BLOCK-KEYED wat diff, then lands the port whole with the pure
guard and the release thunk. TIERS: battery_irgen 7/7;
battery_ir 11/11 beside; fmt canonical on the new file.


### Session 115 (2026-11-02 evening): the docs cut at the soft cap, then S1.3 CUT 1's boot road — the enum-payload conversion whole on the C compiler, two flight finds, and the elem-walker deferral to CUT 3

Opened clean (session 114 committed everything). First commit:
the DOCS CUT at the 1,400-line soft cap's approach —
phase-w-production.md 1390 → 709 (the W.0.2.3h threads-wave
records, 472 lines, and six W.weak landed cut records, 234,
moved VERBATIM into two dated archives; byte-slice
reconstruction proven against HEAD; the D3 docs guard green) —
S13's own landing record needed the headroom.

Then S1.3 CUT 1 (the W.weak row's enum-payload retirement, the
inventory session 114 mapped). THE BOOT ROAD whole: the
tag-dispatch helper (slots + memory flavors, every lane through
the conv bridge — a unified-f64 payload slot pushes wide under
an i32 kernel call otherwise), the copy seats (path/field/index
reads, tuple/array projections, closure copy-in/read, the
make-fill's per-cell retain), the death seats
(emit_value_release's enum arm, the discard park, the
store old-walks, the struct-walker's enum-field arm), and the
scrutinee park on every exit (the peek-keep ent law widened).
TWO FLIGHT FINDS: (1) the PEEK-KEEP DOUBLE RELEASE — a
weak.get() scrutinee's payload +1 IS the peek's keep; the tail
walk must not fire (032_weak_test's regression, fixed); (2) the
ELEM-WALKER CORRUPTION — the []Enum slice-walker family corrupts
at tree scale through json (props2 budget-exhausted, garbage
tags in the encoder; stamped-empty green, the body verified
line-correct) — REGISTERED FOR CUT 3 (the ladder's own
placement of the Vec-element deaths; []Enum blocks free directly
as today). Beside it: the TUPLE/ARRAY binding-death hole
(managed elements never release at scope end, both roads,
pre-existing) registered for CUT 3's family.

ACCEPTANCE: the probe joins tests/lang/enum_payload_release_test
(drops=1, bump 65712); the per-seat witness 7/7; census retain
6→11 / release 6→20 over the copy-heavy fixture; canary
re-pinned once (+128). TIERS: selftest 2277/0; suite 464/464
(json + props2 green); batteries ir 11/11, native 36/36, stmt
50/50, front 54/54, wasm 15/15, selfrun 29/29, floor 31/31, opt
10/10, tail 24/24, inc 8/8, ckcache 17/17; fmt green.

THE SELF ROAD followed whole (the two-road cut's law): the port
seated every site (the walk helpers, the reads, the deaths, the
stores, the widened keep stack, the fill, the captures) and the
probe went GREEN on both roads — but a BUF-payload enum through
a match-heavy program read wrong lanes (enumstr2: is[0] printed
the dispatch selector), a CFG seam between the walk's diamonds
and the match's br_table chain; beside it the registry-order
suspicion (the guard's layout resolution shifts the es order)
and the compile-cost law (the walk-at-every-exit balloons
interpreted compiles of enum-heavy programs — json exhausted
2^34 fuel). REVERTED GREEN per the no-half-conversion law —
the port, the greens, the roots, and the next flight's shape
registered in the row (selftest 2277/0 and suite 465/465 on the
reverted tree).


### Session 108 (2026-10-31 night): N1.isl-lane CUT 3 — the walker-registration find closed at the layout law; the differential peeled the next layer

Opened on session 107's uncommitted CUT 3 fix (the lay.rho
pre-registration + a stale-keyed vtag). The review pass ran the
mechanism to ground before touching anything: `cmp_register` is
idempotent by key (linear dedupe), the entries order is the
pre-pass's own law (prelude-then-BFS, source order, then
`ck.ginsts` — CUT 2C's completion set), every `cmp_register_for`
call site feeds it a layout out of `layout_for` (struct refs →
entries; tuples/arrays recurse into the same seats), and the
native walker synth emits REFERENCED indices only while the
wasm gen emits the whole table — so the pre-registration's one
real cost is a trivial empty-body step fn per never-compared
struct on the wasm road: measured +57 bytes on the seed.self
canary (25,132 → 25,189, output byte-identical, wasm-validate
clean). Boot's own table law (`emit_cmp_prescan`: demand seeds +
a fixpoint closure, ids in prelude-then-BFS order — never
first-use) is the registered minimal-set follow-up if the
file-size debt ever wants it; superdiff's law is behavior, not
artifact bytes, so nothing standing breaks.

The white-box pin: battery_ir's new row asserts the registry IS
the entries image — same length, per-index key agreement, all
plans empty before any fn lowers, decl-order seating, re-
registration idempotent, and the lazy fill surviving (lowering
`B == B` fills B's plan alone; the never-compared A keeps its
empty plan — a seat is not a use). Red pre-fix (10/11), green
post-fix (11/11). The end-to-end probe: `struct A` (declared
first, never compared) beside a compared `struct B` built
`k.cmp.0` pre-fix (first-use table `[B]`) and `k.cmp.1`
post-fix (the entries image `[A, B]`) — behavior identical.

THE LANDING FLIGHT'S OWN CATCH — the fix needed its second seat,
and the differential found it. The first re-mint flew green
through the sequential roads (probe, battery, suites 453/453),
but the differential's grandchild flight refused loudly: `eq
step 21 block count drift (1 vs 0)` — and the same refusal
reproduced in SECONDS on the two-struct probe built `PARK:4`
through the child (the sequential probe had stayed green: THE
FORK ROAD IS ITS OWN PROBE SURFACE — the session's method law).
The root: BOTH fork replays (`par_warm_replay`, the W1 merge)
deduped their cmp deltas against REPLAY-LOCAL vecs, an
assumption that held only while the table started empty. The
walker table never trips it (`layout_of` early-returns on a
pre-seated key — no delta ships), and the enum rows neither,
but the cmp registry's `planned` check reads the PLAN, empty at
a pre-seated seat — so every pre-registered key re-fired its
plan-fill delta, and the replay double-seated it: a dummy tail
row beside the real head seat, the fragment stamps riding the
head id while the plan sat at the tail, the synth's block-count
refusal catching the inconsistent seat. THE SECOND SEAT: both
replays resolve against the LIVE TABLE (`ls.cmp_keys`) — a
delta for a pre-seated key maps to that seat and fills its plan
in place (`cmp_set_plan`), never a second row; the old inline
W1 plan remap extracted to `w1_remap_cplan` (the found-fill
branch shares it); the `>= cbase` fragment-stamp gate keeps its
law (ids below the fork base are the table's own and ride
as-is).

THE VERDICT AT TREE SCALE, three flights: the park-4
(fork-built) grandchild's symbol table is ORDER-IDENTICAL to
the wasmtime-lane child's — every `k.cmp.N` at the same relative
order, the registered find dead; the SEQUENTIAL roads are
byte-identical ACROSS ENGINES (the wasmtime-lane child == a
park-0 native grandchild, byte-for-byte — determinism's purest
form held whole); and the differential, exactly as it did for
CUT 3, peeled the NEXT layer: the park-4 grandchild still
differs from the sequential child by +16,384 bytes with every
function size identical and every symbol identical in name and
order — the whole growth in UNSYMBOLIZED inter-function regions
(gap-diff: +1,380 after comptime's `parse_set_value`, +1,000
after irgen's `ext_import_of`, +708 after ckcache's
`gi_off_num`; sum +11,884 rounded to 4 pages of `__TEXT`) — the
fork merge emits/pads more unnamed code (trampolines, closure
bodies, pool padding) at tree scale, invisible to `nm` (the
pre-fix differential's "every other symbol identical" was blind
to this class too — the 10,221-byte attribution lived half in
it). REGISTERED as CUT 4 on the row; the discriminator is
park-0 vs park-4 through the child (byte-identical at fixture
and 128KB std scale, divergent only at tree scale).

The landing discipline: INC_VTAG re-keyed twice (the battery
row, then the replay fix — final 8650258454988812003, the
one-shot law each time: the tag folded against HEAD's par.rho);
the child re-minted from the fixed tree through the wasmtime
lane (the fork-stub road, sequential lower — codesign valid) and
parked at build/ring; tests/canary/seed.self.wasm + digest
refreshed; the five tracked .mac-arm64 artifacts re-checked over the
new child — byte-stable under this landing (the fixtures
carry no eq-step seats on the native road; the harness-managed
bytes stand); childcanary GREEN whole (loop + collapse +
enumrow); inc-pair GREEN whole over the parked child
(byte law x18, the park gate, every cache-hit line, the edit
harness, the interface columns); boot's suites 453/453 through
the landing.

### Session 110 (2026-11-01, 09:01-): I-6 FLOWN AND LANDED, then I-7 REGISTERED + LANDED whole in the same session — the edit cycle 92s → 23s

**I-7 — THE WAVE SKIP, registered from I-6's attribution and
landed before the session closed.** The cut moves the four
per-ordinal delta segments out of the keyless warm monolith
into PER-ITEM KEYED SEATS (`build/inc/wv_<key>`, the record
rows' own content key, the house fence per file, no ordinal
inside — the caller seats by position); a later miss road
pre-fills every hitting item and the wave lowers exactly the
misses (the workers' skip mask and the parent's record loop
both honor it — mode 2's own machinery one layer up), then the
UNCHANGED `par_warm_replay` applies store-loaded and fresh
deltas alike, and I-6's identity arms the skip scans over the
rebuilt tables on one compare. The soundness is the rows'
discipline one layer down: the deltas are order-relative and a
pure function of the item against the completed tables, so the
content key covers them. THE FLIGHT: cycle **23s** — wave-seats
2,691 of 2,692 pre-filled (exactly the edited fn re-waved),
warm-identity hold 2,692, lower 2,691/2,692 — **4.0x over
I-6's 92s, 13.5x over cold (312s)**; byte law GREEN twice over
independent tree sequences (cycle == cold, 11,599,872), the
fixture pair whole (x18 + every edit column over the I-7
child), battery_inc 8/8 (the seats' own row: round-trip
digests, removal granularity, the fence's single-item refusal,
restore coherent), battery_native 36/36. The peak held honestly:
1,384,333,312 (1.29GiB, +14.6MB over I-6 — the reads replace
the wave's transients; the promised second memory win did not
materialize, the wall is the value). The costs named: +34s on a
cold mint (2,692 seat writes), one small fenced file per item.
THE DISCIPLINE: INC_VTAG re-keyed (2655346322543045773, the
one-shot law); the I-7 child minted through the wasmtime lane
(11,607,408 bytes, codesign valid) and parked as the standing
child; the tracked artifacts byte-stable (inc-pair's cmp green
over the I-7 child); parkdiff GREEN over the commit (the roads
agree at 11,599,872), the edit-cycle row re-flown as the watch.
THE CLOSING PROFILE (the 23s split, exec-start timestamps):
check span ≈ 8s / seats+wave < 1s / lower scans ≈ 4s / isel
scans ≈ 8s / write ≈ 2s — the next levers REGISTERED on the
split's numbers (the ck replay's dry+apply undo-journal, now
with a wall estimate; the isel reads' serialization), neither
rushed in the landing window. THE SESSION'S OWN FIND, kept
honest: a self-inflicted harness collision — the split profile
flew while the edit-cycle watch held the same source file, and
the watch's needle check refused loudly (0 occurrences) before
any build rode; no store or tree damage (both traps restored),
the watch re-flown solo. The lesson lands beside the
selfcli-collision law: ONE flight family owns the working tree
at a time.

**I-6 — the warm identity (the session's first landing).**

Opened on session 109's uncommitted I-6 (the probe + wiring +
battery row + docs with the flight pending). The review pass
verified the probe's format three ways (mint writer, gated
reader, probe reader — field order and fence byte-identical)
and the identity's two sides mint the same formula
(`inc_state_digest` at both the mint and the arming test);
battery_inc 7/7 green over the row. THE CHILD minted through
the wasmtime lane (11,590,824 bytes, codesign valid, parked
beside the HEAD child as zz_selfcli.i6.mac-arm64 for the A/B).

THE FLIGHT, A/B over the same tree (the child the only
variable): A (HEAD) cycle 92-93s / peak 1,523,187,712 (1.42GiB);
B (I-6) warm 297s (the re-keyed vtag's one-time self-heal),
cycle 91-92s, peak **1,369,718,784 — the edit road's peak drops
153,468,928 bytes ≈ 146MiB (−10.1%)** with the identity live in
the meters (2688 items on the skip scans, lower 2687/2688, isel
2895/2896). THE WALL VERDICT IS FLAT and the phase attribution
(timestamped stderr) names why: check exits +0s, the identity
test +70s, the scans done +74s — the floor is `par_warm_wave`,
the miss road's own full-tree mint of the warm streams, which
the identity correctly does not skip. The ~815MB decode was
always a memory floor (C-3.1's map); at native read speed it is
~2-4s of wall. I-7 REGISTERED from this attribution: per-item
KEYED delta streams (the row keys already exist), so a one-fn
edit re-waves its own item and replays the rest — the ~15-20s
edit-cycle class.

THE FIRST-FLIGHT RED, held honestly: the first B flight's byte
law failed ONCE (cycle ≠ cold; artifacts lost to the harness
trap). Reconstructions GREEN: the clean-store sequence (twice),
the exact precondition replayed (the interpreted battery's
fixture rows under the same vtag), the fixture pair whole
(inc-pair byte law x18 over the I-6 child), and the A/B's own
cross-child proof — the HEAD child's and the I-6 child's
artifacts over the same edited tree are byte-identical to each
other. Condition unidentified (the CUT 4 verdict's shape); the
standing watches re-arm at every landing.

The landing discipline kept whole: INC_VTAG already re-keyed by
session 109 (7918059133976469898, the one-shot law — the tag
folded against HEAD's par.rho); the I-6 child re-parked as the
standing child; the tracked .mac-arm64 artifacts BYTE-STABLE
(inc-pair's cmp over the I-6 child green — no re-mint needed,
I-6 moves no emission); the seed self-canary GREEN (bytes
hold); parkdiff + the edit-cycle row re-flown over the commit
as the merge-touching landing's watches.

### Session 109 (2026-11-01, 00:36-): CUT 4's discriminator re-flown clean, three arms — the +16,384 does NOT reproduce; the instrument becomes tools/parkdiff.sh

Opened on session 108's uncommitted probe (a pool-digest + code-len
eprintf pair at `build_native_os_par`'s two seats, never exercised
before the session cut). The review flew it instead of reverting
blind — the probe existed to answer CUT 4's discriminator (does the
registered +16,384 enter at the pool, the code seat, or the mach-o
writer), and one flight per road answers it. THE STAGING LAW held
whole (CUT 2's landing law): both roads build the SAME staged path
inside one scratch root, CWD = the root.

THE THREE ARMS, all at tree scale (2,975 symbols, code0 11,345,474
bytes):

1. **THE PROBE TREE** (HEAD + the inert block, +1,260 bytes inside
   `build_native_os_par`, absorbed by the page slack): park-0 via
   the wasmtime lane vs park-4 through the probe child, stores
   wiped both arms — pool len 53,984 / fnv 1671576164572101067
   IDENTICAL, code len 11,345,474 IDENTICAL, artifact 11,567,104
   BYTE-IDENTICAL (same symbol set, same order, zero gap drift).
   The fork road really forked: four wave workers by pid evidence
   (the `build/parw0_<k>_<pid>_*` record files).
2. **THE PRISTINE HEAD ARM** (git-archive staged, probe-free): the
   park-0 mint is byte-identical to the parked child at build/ring
   — the registration's own "sequential child" anchor verified
   clean — and park-4 through that child over wiped stores:
   BYTE-IDENTICAL again. The probe's content shift masked nothing
   (the arms' agreement closes that exit).
3. **THE IN-REPO ARM** (session 108's exact condition: park-4
   through the parked child in the repo over the REAL stores,
   under the selfcli lock): the grandchild differs from the parked
   child by exactly ONE gap drift — +1,260 inside
   `build_native_os_par` — THE PROBE BLOCK ITSELF (the in-repo
   road builds the working tree, probe included; the parked child
   is probe-free). Modulo the tree's own edit the roads byte-agree
   over the real stores. The drift doubles as the differential's
   positive control: a known content delta between a pair's sides
   shows up as exactly one localized gap drift — the instrument
   can SEE drift; its GREEN on matched trees is not blindness.

THE STORE-FENCE ANALYSIS (why a stale-row mix cannot seat the
growth on the standing key law): the asm-fragment key folds
INC_VTAG beside the fdig and the names-digest (par.rho's I-4 cut
2 law), the ck and lower rows key on the vtag likewise — a
pre-re-key fragment or record misses silently everywhere; there
is no mixed-road seat left on the tree.

THE VERDICT: the registered unnamed-region growth (+16,384 bytes
of `__TEXT`, gap-sum +11,884 after `parse_set_value` and friends)
is NOT a standing property of the fork road on the standing tree.
The original observation's condition is unidentified — the honest
limit of this flight (three arms, cold and real-store, probe and
pristine; nothing reproduces it; the observation was taken by
hand the night the machine carried the landing's other flights).
THE LANDING: the probe reverts (the house law — instruments fly,
knowledge lands); the discriminator becomes **tools/parkdiff.sh**
(git-archive staging of a named tree-ish, road A = the wasmtime
park-0 mint that doubles as the child, road B = park-4 through
that child over wiped stores, the byte-pair verdict, the
gap-drift attribution dump on RED; a `smoke` fixture mode for the
fast mechanics proof) — the watch that re-arms at every landing
that touches the merge, its first flights the three arms above.
The phase-N row's CUT 4 paragraph is corrected to the verdict;
the row's next flight is the perf queue's (see session 106's
re-rank), not a hunt for a growth that no arm can find.


### Session 111 (2026-11-01, 12:25-): C-3.1b — THE UNDO JOURNAL landed: the ck replay walks once, the edit cycle 25s → 21s

The session opened on the uncommitted C-3.1 sketch (rec_replay's
dry+apply doubling replaced by a journaled single pass) and
reviewed it to landing shape. The review's own finds, all fixed
in the landing: (1) the dry pass's VIRTUAL MACHINERY was dead
code on the single-pass road — `VirtMem`, `PendingTy`,
`pending_has`, the `virt`/`pend` locals and four virt-lookup
loops were unreachable (loops over an always-empty vec; the
materialized-member mints seat through the pushed clone itself,
`find_decl_by_key` reading the impl methods the push already
seated) — deleted whole with the stale dry-pass comment blocks;
(2) the eight mega-literal journal pushes collapsed onto one
`undo_seat` constructor (one literal, not eight per site); (3)
the marks/unwind block inside `replay_rows` extracted as
`rec_replay_unwind` — the one all-or-nothing seat the
production loop AND the battery drive, no duplicated logic; (4)
the syms fns put is LOAD-BEARING to journal (check_graph
pre-mints every module's table; an unwound put must leave no
trace or the cold walk resolves through a dead clone); (5) `u8`
is a type name and cannot bind — the battery's load refusal
caught it before any child flew.

THE PIN, new: battery_ckcache's unwind row — the dep record's
last node row rotted to a span no tree carries (the refusal
lands at the applied-check, AFTER the member push, the syms put
and the stamps journaled), the seat unwinds, and the GOOD record
then rides the unwound ck exactly as it rode a never-touched one
(dump, registry and tables equal; both lanes strictly in
g.modules order). The row's own find: `dec_recs_of` ALIASES the
ck's collected rows — a second decode shares storage, the rot
leaked into the good copy through the alias and the first flight
refused honestly; the rotted copy now rides its own cold ck.

THE FLIGHT (A/B, tree scale, the same healed tree, the child the
only variable; the C-3.1 child re-minted through the wasmtime
lane — 11,607,552 bytes, codesign valid): A (the I-7 child)
cycle 25s / cold 244s; B (the C-3.1 child) cycle 21s / cold
241s — **−4s, the registered ~3-4s estimate confirmed**, ck
65/66 both rows, the byte law green over each child's own
cycle==cold. The A/B warm columns are not comparable (A's paid a
full store self-heal after the battery runs disturbed build/ck;
B's rode A's fresh heal) — the cycle column is the measurement,
named honestly. The dry/apply divergence refusal class died with
the journal (a walk cannot diverge from itself;
ck_from_ckstore's loud-refusal arm deleted).

Gates: battery_ckcache 17/17 (the new row), selftest 2277/0,
suites 453/453, the full 2b battery set green (20 files), the
child re-parked as the standing child. Docs: check-cache.md's
C-3.1b row + §6 lever text, incremental.md §10's lever (a)
closed. The queue's live head is now the isel fragment reads'
serialization (8s of sequential IO; measure the probe's
read-vs-serialize split before cutting).

Continued (session 111, the perf queue's item (b)): the isel
reads' attribution MEASURED and corrected, then b-1 landed. The
instrument flew (not landed): stderr marker lines timestamped
externally by the harness — the native seat carries NO clock
(the tnow_ns/time.now attempt refused at native isel:
clock_time_get is W.R12's deferred tail, "the wasm kernel fns
are not native fns"; the marker-stream method replaces it, and
its first flight caught a self-inflicted harness collision —
two warm flights truncating one capture file, the reader kept
its offset; ONE flight family owns the capture too). THE
CORRECTED SPLIT (warm full-hit road, tree scale): the ~7.5s
span = the LOWER probe 4.10s (digest 0.28 + the O(rows) row
scan 0.22 + read/rsum/sidecar/decode/belts 3.24) + the isel
prelude 0.64 + the isel probe's read+fence 2.60 + wave-2
1.71; the fdig ser is FREE (0.03s over 2,900 ordinals), and
the raw IO floor is 48ms (cat of all 2,899 asm files, warm) —
the registration's "8s of sequential file IO" was the rho-side
byte-walk, never the syscall. b-1 LANDED: fence_scan's two
byte passes collapsed to one (fold + copy in a single walk)
with Vec.reserve_exact (C-3.1's own reserve law) killing the
doubling growth — bytes out and the checksum verify unchanged;
battery_ckcache 17/17 + battery_inc 8/8 (both fence arms
pinned by the standing rot rows), the full 2b set green,
selftest 2277/0, suites 453/453; the tree row over the
re-minted child: cycle 21s → 19s (the day's arc 25 → 21 →
19s), cold 251s, ck 65/66, the byte law green. REGISTERED by
the corrected profile: (b-2) the lower probe's 3.24s
read+verify+decode body — the fork-reader shape (workers
inherit the tables, verify belts in-shard, ship decoded
streams home per ordinal); (b-3) the isel probe's remaining
read body rides the same fork; the row-scan Map a 0.22s cheap
seat.

Continued again (session 111, b-2): THE PROBE BROOD landed —
the lower probe's read+verify+decode body forked the wave's own
pattern, the edit cycle 19s → 16s (the day's arc 25 → 21 → 19
→ 16s over one session). The shape: inc_probe_item — ONE
per-ordinal road extracted from the serial loop (the no-copy
law; the serial probe and the brood worker drive the same
body), park workers forked before wave-1 (tables inherited by
fork semantics — the parent mutates nothing between fork and
wait, so the inherited tables ARE the live ones the serial road
belts against), each walking its shard through the whole probe
road and shipping the decoded streams home per ordinal through
the records' own codecs (ser_irfn/the four deltas/the sidecar's
stubs+lits+id rows); the parent merges STRICTLY BY ORDINAL,
rebuilds the manifest rows from its own table (inc_row_of, one
builder), and treats every absent or rotten ship as a plain
miss — the wave lowers it fresh. A first-fork refusal falls
back to the serial probe whole; park==0 keeps it (the
self-build road's law). THE FLIGHT: lower-from-cache 2703 of
2703 through the brood on the full-hit road; the row GREEN
(cycle 16s, cold 266s, ck 65/66, bytes identical over the
edit); inc-pair x18 GREEN; parkdiff GREEN over the working tree
(park-0 == park-4 == 11,632,640). THE FINDS: (1) the byte-pair
first flown RED at tree scale (park0-warm vs park4-mint, 81%
content) — decomposed by the prefix discriminator: the brood's
warm artifact's first 11,632,640 bytes byte-equal the cold
mint's WHOLE artifact, the +16,384 being a trailing
ad-hoc-SIGNATURE page — THE CUT-4 MECHANISM VISIBLE AT LAST
(the signature's 16KiB quantization at the file tail spills on
some size regimes; the code identical whole; registered as the
CUT-4 watch's resurrection, content-benign — the parkdiff
verdict over the same tree is GREEN, the spill only showing on
the warm-vs-cold tail compare); (2) the park-0 MONOLITH road's
code layout at tree scale differs from both fork roads (its
own never-pinned compare — OPEN, needs a watch before any law
is claimed); (3) the instrument lesson: my park0/park4 "byte
pair" was a NOVEL shape — the standing laws (the pair x18, the
row, parkdiff) each pin their own columns, and the novel
compare's RED decomposed into one content-benign mechanism and
one open question, neither blocking the landing.

### Session 113 (2026-11-01, 22:37-): b-5 CUT 1 — the vtag seat splits out (the design row decided: the harness-baked constant); opens with the tree clean

Session 112's four landings (b-3/b-4/the litter sweep/the b-5
mechanism survey) carried their record in incremental.md's own
sections but no log entry — noted here so the gap is greppable;
this session continues that arc. Opened with NOTHING uncommitted
(the requested review of uncommitted changes found a clean
tree). THE CUT: `INC_VTAG` moves out of par.rho into the
GENERATED module `libs/compiler/vtag.rho` (never hand-edited —
the header carries the law); `tools/inc-vtag.sh` grows `-w`
(rewrite from the tool's own template when the tag moved — the
one-shot re-key law made mechanical) and `--plain DIR` (the
mint lane's non-git fold, same relative-path form — a faithful
copy tags equal to the git mode, proven; a stray file in a copy
over-keys, which is a miss, never a wrong hit). THE EXCLUSION
LAW: vtag.rho folds out of its own digest set — the generated
constant never moves its own key (proven by appending scratch
bytes and re-running: the tag stood, the -w write healed the
file). Re-key: 18428269195035562744 over 105 tracked files.
PROOF, all fast rows: the tool's own four (determinism,
self-exclusion, plain-parity, one-byte sensitivity); boot
builds the self compiler whole (0.6s — vtag.rho resolves
through par's use); the wasm road (wasmtime) runs the rebuilt
module building hash_law_test green; selftest 2277/0. The
mechanism decision itself (the survey's three candidates): the
harness-baked constant wins — pure function of source bytes, no
new comptime capability, no environment-coupled keys; the
runtime request-channel seat loses on key determinism across
hosts. CUT 2 registered next: bootstrap bakes the tag into the
mint's copy, then the vintage law's proof flight (two mints,
one store).

### Session 113 (cont., 2026-11-01, 23:0x-): the io.remove seat LANDED as k.unlink — and the seat's survey flushed out the arm64-linux *at call-shape defect in its own family

THE SEAT (the litter sweep's registered "proper future seat"):
std.process.unlink(path) -> i64 — the exec family's fifth (the
anchor native_unlink intercepted at the native lower beside
chmod/mkdir; k.unlink in the family's want/allow/rt tables, par
and driver both). THE FAMILY FIND, held honestly: seating unlink
forced the syscall-table read, and the arm64-linux rows of
k.chmod/k.mkdir pass the DARWIN call shape (path x0, mode x1) to
the asm-generic numbers 53/34 — which are FCHMODAT/MKDIRAT (the
plain entries do not exist on arm64 linux), so both seats could
only answer EBADF on a live linux-arm64 child; never caught
because the ELF roads' live E2E rides the pending linux box
(N1.d1's open tail). THE FIX, one law: every path syscall after
exec carries the *at shape on linux-arm64 (AT_FDCWD movn #99 in
x0, the window path in x1, mode x2, fchmodat's flags zeroed in
x3; k.unlink seats correct from birth — unlinkat 35, flags
zeroed). x86_64 keeps plain entries (87); darwin its own (10).
PINS: battery_native_v6's chmod/mkdir linux-arm64 rows re-pinned
(84/80 bytes, the AT_FDCWD lane at offset 52) + three new
unlink rows (mac 112 / larm 84 / lamd 80 — offsets computed from
the emitters' own dump probe, then asserted); 26/26 green.
PROOF: selftest 2277/0; battery_inc 8/8, battery_ckcache 17/17;
native103 (refusal road) + native104 (the E2E fixture) green
interpreted; the re-minted child (11,657,880 bytes, codesign
valid) builds native104 and the artifact runs the live column —
write, unlink==0, read refuses, re-unlink negative, the tmp file
gone. The harness sweep stays the interim rider (a rho-side
sweep needs the child to run it — registered follow-up). BESIDE
IT, IN FLIGHT: the vintage law's first flight (tools/
inc-vintage.sh) caught the ck store riding a foreign-vintage
HIT — driver.CACHE_VER is a schema axis with no vintage — the
fix (ck_ver: schema + the decimal INC_VTAG) lands as b-5 cut 2
with the re-flown law.

### Session 113 (cont., 2026-11-01, 23:5x-): b-5 CUT 2 — the vintage bake + the ck store's foreign-vintage HIT, caught by the row's own flight and healed (ck_ver)

THE BAKE: bootstrap's wasmtime mint regenerates the copy's
vtag.rho (--plain) before compiling — the child's tag is the
digest of what the mint compiles; a stale tree heals at the mint
(the k.unlink landing's own mint rode exactly that heal). THE
FLIGHT (tools/inc-vintage.sh): child A cold/mint/hit x3; child B
(a comment byte, tag moved) over A's store must plain-miss every
row. **FIRST FLIGHT RED, held honestly: the inc store obeyed
(warm/lower/rewrite/isel all silent) but `ck-from-cache (1 of 1)`
HIT — driver.CACHE_VER ("ck5") is a schema axis with no vintage;
check-cache.md's "one bump refuses both caches" existed as prose
only.** The hit was latent for the comment class (a1 == b1,
identical codegen) but a real checker edit would replay stale
conclusions through the same door. THE FIX: driver.ck_ver() =
CACHE_VER + ':' + decimal INC_VTAG, threaded through par's
build-road gate and zz_selfcli's ckdigest verb (ckcache stays
driver-free, the extraction law). THE LAW RE-PROVEN GREEN, the
second flight's columns plus the manually completed tail (the
first assertion was stricter than the gate's own print law —
`ck-from-cache (0 of 1)` is the gate PRINTING its miss, inc-pair's
"(0 of" convention; the script's matcher now knows): B1 over A's
store — zero inc hits, ck 0-of-1, a1 == b1 (identical codegen,
different keyspace); B2 — every hit line, bytes stable; CB —
cold over wiped stores byte-equal. THE STANDING LAW, structural
now: cross-vintage store rows are plain misses at EVERY layer;
the OUT-OF-CONTRACT registration on cross-child artifact compares
retires (such a compare is now just a cold build). Re-key
8764187951507008636. selftest 2277/0, battery_inc 8/8,
battery_ckcache 17/17 on the cut's tree.

### Session 113 (cont., 2026-11-01, 02:0x-): W.weak's third find, first half LANDED — the peek keep dies on every exit, both roads

THE FIND (session 106's registration, the WAT census: retain 12/
release 12, net rc 0, the target never died): the weak.get()
peek keep released at the match's TAIL only — an arm that
returns (or breaks out of the enclosing loop) mid-body never
reaches the tail and leaks one parked rc. THE LANDING, both
roads in one cut (the weak rows demand byte-agreement): BOOT
seats the keep in the scope machinery — a ScopeEnt planted at
the retain (the payload type drives the plain rc release), the
divergence cleanups release it, the match's tail releases AND
POPS the ent, so each runtime path fires exactly once; a first
attempt that only moved the release to the enclosing scope's END
was RED on weak_none_test's resurrected row — the keep's
liveness window is the match itself, a pinned law (arr_pop_
added to the array API for the ent's tail pop). SELF threads
the keeps: Lower.keeps (sp-indexed, KeepEnt = the retain call's
dst reg + the loop depth at the match seat); the join releases
the match's own band; a RETURN/become releases all before its
unwind; a BREAK/CONTINUE releases only the keeps whose match the
TARGET loop encloses (LoopCtx.stack_idx — their joins are inside
the loop, skipped by the jump; the outer keeps survive to their
own joins). TWO emit-time defects found and fixed by the
fixtures on the way, both instructive: (1) the release helpers
CONSUMED the keep stack — a return inside one if-branch zeroed
the keeps a later break in the same arm still owed (boot's
saved-nscopes law re-learned: divergence walks are PURE
emissions, the stack stays for the paths that flow on); (2) the
join's base mark was captured AFTER the push — it released
nothing, a dead-code pass pruned the now-unused retain, and the
keep vanished whole (the wat census caught it: brk_path carried
no retain at all). THE WITNESS: tests/lang/weak_keep_exit_test.rho
— the arm-return, the break, and the survivor (an inner-loop
break inside the match's arm must NOT release the outer keep; a
double release traps) — RED on pre-fix boot (ret-still-alive,
rc 1), GREEN both roads (drops 1/2/3; boot 66208, self 66208 —
the roads' bumps AGREE on this fixture), the battery_selfrun
floor row beside (its earlier 65984 pin was the buggy build's —
re-pinned). THE SET-HOLE (the wrc parking, the second accounting
hole of the registration) stays REGISTERED.

### Session 113 (cont., 2026-11-01, 03:4x-): W.weak's third find, second half LANDED — the element store's old-view wrelease, and the parity find underneath it

THE CUT: the slice element overwrite releases the OLD view's wrc
(the field store's own law, mirrored at the element store) —
boot's emit_index_store_target gains the TY_WEAK arm, self's
low_index_store gains the Weak-lane Load+Release in the
plain-store arm. THE PARITY FIND on the way, bigger than the
leak itself: the SELF road refused the WHOLE Vec[weak]
element-store road ("this element kind rides a later wave" —
elem_width_of's missing Weak case) while boot accepted and
leaked — a standing boot/self parity defect no fixture had ever
reached; the width case (one i32 handle lane, 4 bytes, the
Atomic/Shared law's own row) unrefuses the road. THE WITNESS,
held honestly: the wrc leak is behaviorally UNOBSERVABLE
in-language (addresses are never observable; the bump did not
move at one or ten iterations — the census is the only witness
class, the registration's own method): boot's Vec.set
instantiation gains EXACTLY ONE wrelease call pre→post (the wats
byte-differ; the first comparison read IDENTICAL wats — a stale
binary from a stash-mtime race with make, the forced-rebuild
pair differs — the mtime-race trap recorded), self's
instantiation reads wretain 1 / wrelease 2 (balanced: the
path-read's +1 absorbed by the element, the old view released,
the param's own death) where the pre-fix road produced NO module
at all. tests/lang/weak_elem_overwrite_test.rho pins the
behavior both roads (drops AGREE at 22 — the roads' counts
converge on this fixture; bumps per-road, boot 66736 / self
66656) + the battery_selfrun_floor row (the unrefusal is the
row's own point). TIERS: selftest 2277/0; the suite 455/455;
floor 27/27; battery_inc 8/8; battery_ckcache 17/17. REGISTERED
follow-up: the census as a standing TOOL (a watdiff-mode kernel-
call counter — tonight's ad-hoc greps mis-mapped fn indices
twice: the import offset and the beside-source/beside-output wat
split are the two traps).

### Session 113 (cont., 2026-11-02, 05:2x-): the session's close — GATE GREEN whole, the canary re-pin, the fresh child, and the coverage batch with the read-side registration

THE FULL GATE ran twice tonight: the first caught the self
canary byte drift af1b923 owed (the seed carries a weak.get
match at seed.rho:63 — the peek-keep emission moved the SELF seed
lawfully, 25189 → 25188; the BOOT seed rebuilt BYTE-IDENTICAL,
its emission shape unchanged) — refreshed through the gate's own
determinism discipline and re-flown: **GATE GREEN whole** (selftest
+ suites + white-box + canary + fmt + 245 validated binaries +
wasmtime corpus + the map + dump determinism + port map + the
three parity legs + fuzz + docs + the native ring CI form +
childcanary + inc-pair x18). THE FRESH CHILD re-minted from the
final tree (11,674,928 bytes, the vintage bake riding) and the
inc-pair re-flown GREEN x18 over it; native104's live column
re-run through it. THE COVERAGE BATCH: native104 gains the
directory-refusal and over-cap fail-cell rows (the negative
edges of the seat); weak_keep_exit gains the CONTINUE path (the
jump release's to-header branch — green both roads) and the
NESTED-peeks row (the keep-band discipline, the inner join
releasing the inner keep first — green both roads, the roads'
bumps AGREEING at 66656); the inc-vtag tool's absent-file
regeneration edge proven beside. THE READ-SIDE QUESTION
REGISTERED (the closing audit's find): the weak-element READ
road yields a BORROW where the rc road retains-on-read — the
self-store shape under-counts wrc by one and discarded weak
element temps double-decrement; a design row (which side is the
law), blocked on the census TOOL registration. TIERS at close:
selftest 2277/0; the suite 455/455; battery_selfrun_floor 27/27.

### Session 113 (cont., 2026-11-02, 05:4x-): THE CENSUS TOOL — the counting-law witness class, made structural

tools/watcensus.py: per-fn kernel-call counts over a .wat (a fn
substring filter, or --totals), owning both of tonight's index
traps structurally — the IMPORT functions come first in the wasm
index space, and fn matching is suffix-based over the fN_ names.
Proven on the session's own historical pair (the set-hole's PRE/
POST wats, kept in /tmp): Vec.set k.wrelease 1 → 2, the arm's
one call, one line each — the ad-hoc grep dance that cost half an
hour is now a tool invocation. The read-side design row's
prerequisite is seated.

### Session 113 (cont., 2026-11-02, 06:0x-): the census tool's FIRST LIVE USE — the read road's under-count, numbered

A two-read fixture (one bound weak element read, one discarded
temp, a get-peek) through the self road: read_two counts
wretain=1 / wrelease=7 — NET MINUS SIX wrc per call. The read-
side question is no longer a design nuance; it is a live under-
count (leak-class: wrc driven negative through the unsigned
reclaim gate, blocks never return). The suspected seat: the
[]weak SLICE value's death lane (items() returns a borrow; the
discard law may be treating the slice's element kind as a weak
VALUE). Registered with the numbers in the W.weak row; the fix
is a docs-first census-balanced arc, not a rushed arm.

### Session 113 (close, 2026-11-02, 07:1x-): the read-arm attempt, REVERTED green — the session's ledger

The read-side fix was attempted within the hour's timebox: the
wretain-on-read arm on both roads (the rc law's mirror), census
delta proven (read_two wretain 1 → 3, the deaths pairing by
construction) — but NO runtime discriminator could be built: the
wrong-alive shape (a prematurely-freed block reused, the survi-
ving view reading the new rc) never fired — the allocator's
reuse is not forceable from the language, and the bump
differential (pinned vs reused) did not move at fixture scale
(the class ladder had other blocks). REVERTED whole per the
timebox: a counting-law change without a red-turned-green
witness is not landed; the registration (numbers, suspected
seat, the design row) stands in the W.weak row. THE LEDGER, ten
commits: the vintage law whole (the vtag split, the mint bake,
the ck store's schema-only axis caught by the row's own flight
and healed), the unlink seat with its family's arm64-linux *at
call-shape fix, the two W.weak accounting leaks (the peek keep
on every exit; the element store's old view) with the parity
find beneath the second, the canary re-pin the peek-keep owed,
the coverage batch (negative edges, the continue and nested-
peeks rows), the census tool, and the read-side under-count
REGISTERED with its numbers. Verification whole: the full gate
GREEN (all legs), the fresh child minted (11,674,928 bytes),
inc-pair x18 green over it, and at close selftest 2277/0, the
suite 455/455, the floor 27/27, inc 8/8, ckcache 17/17.

### Session 113 (cont., 2026-11-02, 01:5x-): W.weak cut 2(a-2)'s SHAPE (ii) LANDED — the weak.from deferral, and the parity defect it exposed

THE DEFERRAL: weak.from's operand check defers over a bare type
parameter (the generic-body wall's resolution, the Option-payload
law's precedent) — boot scans the fn's merged gparams (the
owner's set rides first) plus the generic impl's own params (the
Eq-bounds law's arm); the instantiation's re-check refuses the
non-struct substitution with the same text. THE FIND BESIDE IT,
latent: self's checker never validated weak.from's operand AT
ALL — weak.from(5) built weak[i32] WHOLE, silently, where boot
refused at the declaration — self now carries boot's text at the
CONCRETE operand and defers only bare params, exactly the same
law. PINS: tests/lang/weak_from_generic_test.rho (the deferred
generic fn, the struct instantiation reading alive, both roads)
+ tests/diag/weak_from_i32_test.rho (the i32 substitution
refused on both roads — the deferral defers, never waives).
THE ACCESSOR SHAPE (a) PROVEN impossible beyond the bounds wall
in trying: Vec.get_weak would have to PEEL weak off the element
type; a WeakVec sketch in std failed at var-nested instantiation
(Vec[weak[T]] inside a generic body does not unify) — the family
stays registered behind that checker work. TIERS: selftest
2277/0; the suite 457/457; floor 27/27; inc 8/8; ckcache 17/17;
typarity 172/172 byte-identical (the checker change moves no
corpus diagnostic). The stale-binary mtime trap bit ONCE more
(the forced-rebuild discipline held).

### Session 113 (cont., 2026-11-02, 03:4x-): THE RHO-SIDE SWEEP — the io.remove registration's follow-up, seated by std.fs

tools/ships_sweep.rho: the litter sweep in rho itself — and the
finding is that the registration's premise was too narrow: the
INTERPRETER road reaches the real fs with absolute paths through
std.fs, so no child and no new intrinsic was required
(std.fs.remove existed since the 0.2.2 kernel wave). First live
run between families: 1,096 dead ships out of build/. The shell
sweep stays the structural form (scale); the rho one is the
language-surface proof. tests/std/sweep_test.rho pins the law
self-cleaning (the three prefixes, the survivor, the temp dir's
own death — the suite leaves no litter). TIERS: selftest 2277/0;
the suite 458/458.

### Session 114 (2026-11-02, 02:4x-): CUT 1 of the read-arm arc — SELF'S DISCARD SEAT, the parity defect the census scoping forced live

The read-side design row's first cut, and the scoping changed the
plan: re-taking the census (watcensus over fresh probes, both
roads) found the registered under-count's seats AND a second,
larger defect — SELF'S BARE-STATEMENT DISCARD WAS MISSING WHOLE.
lower.rho's ExprStmt ran `let _ = low_expr(...)` with no release
lane; the defer replay and the arm/block tails carried the same
hole. Boot's emit_discard_value has released managed discards
since B7.1 — so self LEAKED every bare-discarded managed value:
a Vec[Inner] element read dropped bare counted drops=0 against
boot's 1 (runtime-proven, not census-inferred); a bare format(...)
statement sreleased on boot and leaked its block on self
(wat-censused: no k.srelease existed at the seat); the if arm's
tail, the comptime-folded arm, and the match arm's tail all
leaked the same way. THE FIX: low_discard_val — the
emit_discard_value twin (buf sreleases the data pointer, fn
releases the box, rc drops, weak wreleases through the irgen
routing law), wired at SIX seats: ExprStmt, the defer replay in
pop_scope_effects AND unwind_to, low_block_stmt's tail,
low_arm's vreg-None tail (the statement if), low_match's
!is_value arm, and low_stmt's comptime-folded If return
(Reg-guarded — the branched form's join carries nothing).
PINS: tests/lang/discard_release_test.rho — five shapes + the
while tail over ONE block (drops=1 only when every read keep
died with its statement; the pre-fix self road printed 0), the
format loop's bump flat (boot 67232), and the floor battery row
(self 67184, the roads' standing 48-byte first-Vec noise).
TIERS: selftest 2277/0; suite 459/459; floor 28/28; front
54/54; stmt 50/50; wasm 15/15; inc 8/8; ckcache 17/17; the
self canary byte-HELD (the seed carries no discard shape); the
vtag re-keyed (1018227538138985458). CUT 2 (the weak read arm
itself — wretain at the four read seats) rides next.

### Session 114 (cont., 2026-11-02, 04:0x-): CUT 2 — THE READ ARM LANDED, and the stride find that forced the wrong-alive witness live

Two commits, one arc. The read-arm scoping re-took the census
(watcensus over fresh probes, both roads) and the numbers
rewrote the plan: (1) the registered under-count's seats are
the element/field read lanes — boot's emit_index plain-load and
ND_FIELD tail, self's low_index/low_field scalar tails — all
four borrow where the rc road retains; (2) SELF'S DISCARD SEAT
WAS MISSING WHOLE (CUT 1, its own commit); (3) THE STRIDE FIND:
boot's elem_width sized the weak handle at 8 (the elem_size
fallthrough) where self seats 4 — each road internally
consistent, every fixture indexing element 0 where the strides
coincide, but the roads' weak layouts disagreed and boot's
set-hole old-view release read the wrong slot at index >= 1
(releasing padding as handles; the replaced view's wrc leaked
on). THE LANDING: elem_width's TY_WEAK case (4, the Atomic/
Shared one-i32-lane row's own precedent), the four wretain
seats (boot's two call sites, self's two Retain arms — the op
routes to k.wretain by the vreg's Weak type), and the wrong-
alive witness the original registration held UNFORCEABLE fell
out of the stride fix's allocation shift: a scrutinee read
unpinned a stored view, the target's death reclaimed the block
through the open wrc gate, the next printf recycled it, and the
following read answered SOME with the recycler's bytes — the
churn-alloc witness now pins the class on both roads.
tests/lang/weak_read_arm_test.rho (elem/field/bind pin rows;
boot bump 66768) + the floor row (self 66672) +
weak_elem_overwrite's bump re-pin (66736 -> 66752, the 4-byte
cells' allocation shift). TIERS: selftest 2277/0; suite
460/460; floor 29/29; front 54/54; stmt 50/50; wasm 15/15; inc
8/8; ckcache 17/17; the self canary byte-HELD; the census
balanced (read_two 3/3 exact on self, boot 3/4 with the
dual-path tail's static duplicate — the documented exception).
The read-side registration is CLOSED; the W.weak queue keeps
the S1.3 enum-payload ladder and the var-nested instantiation
work.

### Session 114 (cont., 2026-11-02, 06:5x-): THE VAR-NESTED WALL, MAPPED — two boot cuts landed, three rungs registered

The var-nested timebox re-opened session 113's sketch failure and
found it was never one wall: (1) LANDED, boot's 'T' vs 'T' trap
AT ITS ROOT — check_annotation left gparam names as the raw
nullary TY_APP ("pass through untouched", the walker's own
words), so `let y: T = v;` in a generic body errored
render-identically; the body walker also never recursed into app
args, so Vec[weak[T]]'s T was unreachable. Both walkers now
rewrite in place and recurse. (2) LANDED, the want-blind ret —
ck_subst_ret recovered bindings from args only; Vec.default()
inside a generic body left the element open ('Vec[T]' against
the annotation); the want threads through all four call sites
now. (3)-(5) REGISTERED with exact seats: boot's ck_unify needs
entry-deref (the receiver's self-unify binds push's T :=
weak[T'], the later T-vs-T arg unify reads ty_eq(weak[T'], T)
structurally — proven by instrumented trace; the first deref
attempt HUNG the checker, the occurs-check discipline is the
real work); self's default$T lowering (the bare-var element
make); the zero-arg free-fn want (the §25 rebind requires an
owner). THE PREMISE CORRECTION: self's checker ALWAYS handled
var-nested annotations (ty_gparamize recurses whole) — the
session-113 attribution was self's LOWERING wall, not its
checker. PINS: tests/lang/generic_annotation_test.rho (the tvar
row green both roads; the nested-weak rows named in-fixture as
riding the walls). TIERS: selftest 2277/0; suite 462/462.

### Session 114 (cont., 2026-11-02, 08:0x-): RUNG (5) FLOWN AND REVERTED GREEN — the parity law held over the easy boot win

The zero-arg free-fn want flew on boot in minutes (pick_overload's
!branch ret-unify; vn6/za green) — and the session reverted it
whole: self's twin needs NODE PLUMBING (the lowerer re-derives a
call's instance from ARG TYPES; a zero-arg call's want-bound
instance must ride the call node — a new checker-to-lowerer
surface), and without it self checks green then dies at lowering
("the generic instance of 'mk' was not registered" — a worse
refusal than the clean "cannot infer"). The rung-(3) coupling
proven the same hour: self's unify_into lacks the Weak arm (the
fallthrough same() refuses weak[T]-vs-weak[Concrete]) — adding
it immediately regressed vn4's push through the same bound-var
conflict boot hits (T := weak[T'] bound, T-vs-T reads it
structurally). The arm and the deref discipline are ONE cut.
The wall map in the W.weak row now carries all of it; the
session's ledger stands at FIVE commits with the map as the
sixth deliverable (docs-only beside the landed cuts).

### Session 114 (cont., 2026-11-02, 08:5x-): the coverage batch + the regression the closing tiers caught

The close-out coverage pass landed three rows and caught its own
regression: (1) tests/diag/generic_annotation_mismatch_test.rho —
the normalization's NEGATIVE twin (i32 against the gparam refuses
by name in the generic body, both roads); (2) tests/lang/
weak_discard_test.rho + its floor row — the weak element read's
BARE-DISCARD row (the read's +1 dies with its statement; the none
row rides the zero handle's guards; boot 66240 / self 66192);
(3) the regression: the 'T'-normalization's args recursion BAILED
on named aggregates the BODY walker's plain lookup cannot see
(battery_inc's Vec[CmpSlot] — the use closure lives in the decl
pass's law) — battery_inc 0/8 at the closing sweep, healed by
splitting the walk (normalize_tvar_arg rewrites gparams only,
never diagnoses; the top-level name keeps the existing bail).
THE LESSON for the ledger: the tier sweep after EVERY commit is
not ceremony — the checker-cuts commit rode green on
selftest+suite and the breakage surfaced only at the battery
leg; the closing sweep is what owns cross-module resolution
shapes the fixtures never see. TIERS whole: selftest 2277/0;
suite 464/464; floor 31/31; inc 8/8; ckcache 17/17; front 54/54;
stmt 50/50; vtag re-keyed.

### Session 114 (cont., 2026-11-02, 04:0x-): RUNG (3)'s ROOT FOUND — the name-keyed substitution aliases same-named tvars

The full gate closed the eight-commit ledger GREEN whole (rc 0 —
every leg: canary, parity, corpus, fuzz, the incremental pair).
The rung-(3) flight then found the wall's true root: the deref
patch alone hangs (the first flight); the deref + occurs-check
patch refuses the LEGAL binding T := weak[T] — push's T and the
enclosing generic's T are DISTINCT variables sharing one name,
and the name-keyed subs cannot tell them apart (the occurs check
reads the caller's same-named T as the callee's own). Either
failure mode names it: the rung needs variable identity beyond
names (alpha-renaming at instantiate, or id-carrying tvars) —
an S1.3-scale checker-core rework, registered as such. Both
flights reverted green; the baseline holds (boot: the push wall;
self: vn4 green through the permissive fallthrough).

### Session 114 (cont., 2026-11-02, 04:2x-): the S1.3 CUT-1 site inventory — the scoping cut

With the rung-3 root finding consuming the deep-checker budget,
the S1.3 ladder got its scoping cut instead of a rushed
conversion: the full site inventory (~14 per road, both arms
named per site — C1-C9 the copy seats gaining the tag-dispatched
retain, D1-D4 the death seats gaining the release; enum locals
already TRACK at scope end, emit_value_release is merely a
no-op for them today), the verification plan (the probe, the
per-site census counts, battery_ir/native, the canary re-pin
with legs 2f/3, json/props2 as the copy-aliasing canaries), and
the scope verdict: ~28 sites + the inline tag-dispatch helper —
the S1.3-scale rework the row always named. The 2026-10-31
flight's lesson (a rushed half-conversion reverts) stands; the
inventory is CUT 1's map. The probe re-verified RED at /tmp
(drops=0, both roads' leak law byte-identical).

### Session 114 (cont., 2026-11-02, 05:0x-): RUNG (4) LANDED — self's template guard on the §25 associated want

The var-keyed-instance wall fell: self's associated-call road
(§25's want-rebind, check/lib.rho) instantiated the owner's
instance from the want WITHOUT boot's generic_ctx guard — inside
a generic body the want's VAR element registered default$T, and
the lowerer refused it ("this element kind rides a later wave").
THE FIX mirrors boot's template law whole: inside a generic body
(cur_gps non-empty) the rebind SKIPS the registration — the ret's
Self takes the want's SHAPE (ty_gsub Self := w) so the
annotation compares green, the generic fn passes to the emit
whole, and the CLONE's re-check seats the concrete instance its
own want carries. tests/lang/generic_annotation_test.rho REGAINS
its vec_mk row (the want-driven default + push + read inside the
generic body — both roads green, "vec-passes 3"). The neighbors
hold: vn4 green on self (the permissive-fallthrough push), za
still refuses cleanly (rung 5's node plumbing unlanded). TIERS:
selftest 2277/0; suite 464/464; floor 31/31; front 54/54; inc
8/8; ckcache 17/17; canary HELD; vtag re-keyed.

### Session 114 (cont., 2026-11-02, 08:0x-): THE RE-MINT'S OWN FIND — the native road refused Release(I64(0))

The parked-child re-mint (12 commits stale) exposed what every
green tier had missed: the wasmtime lane died at "native: release
needs a register operand" in parse_const_static_extern. THE
CHAIN, traced with an instrumented refusal: the read-arm arc's
new discard seats park a literal-0 under a managed type (a dead
lane's unit value), the CONST FOLD inlines the parked register
into the operand — Release(Val.I64(0)) — which the WASM road
tolerates (the kernel guards no-op it) but the NATIVE rewrite's
matcher only handled Val.Reg. THE FIX: the native Release
matcher gains the literal-zero arm — the zero-safety law's own
no-op (the pool guard no-ops the call; nothing observed, nothing
counted, the op leaves — the elision's immortal-drop precedent),
the op drops. The wasm road's tolerance and the native road's
drop now agree semantically. THE RE-MINT LANDED: 11,691,400
bytes, codesign valid, the child builds hash_law_test green.
TIERS with the fresh child: selftest 2277/0; battery_native
36/36 (the live column through the NEW vintage); suite 464/464;
inc 8/8; ckcache 17/17; vtag re-keyed. THE LESSON beside the
tier-sweep lesson: the MINT is a tier too — the parked child's
staleness was hiding the only road that exercises the native
rewrite over the full compiler.
