# Status log — 2026-11-19 … the native close (live)

**LIVE** — session 176 and later land here, NEWEST ENTRY FIRST (the
index's law: new entries go just under the `---`, at the top of the
entry block). Sessions 173–175 moved verbatim to
[2026-11-19--11-21-s173-175-d2lnx-linux-e2.md](2026-11-19--11-21-s173-175-d2lnx-linux-e2.md)
at the 2026-11-21 soft-cap cut (session 181's landing crossed the
~1,000-line protocol boundary). Sessions 161–172 moved verbatim to
[2026-11-14--11-19-s161-172-d2-e1-flights.md](2026-11-14--11-19-s161-172-d2-e1-flights.md)
at the 2026-11-19 soft-cap cut (the file rode the ~1,000-line
boundary's overdue line through the D2 and E1 flights).
Sessions 151–160 moved to
[2026-11-12--11-14-s151-160-d1-value-e2.md](2026-11-12--11-14-s151-160-d1-value-e2.md)
at the 2026-11-14 soft-cap cut (the ~1,000-line protocol boundary,
D1's law — the cut rode the boundary's overdue line, the file at
1,043 at HEAD; the repayments' own touches — the 158 entry's
title, CUT-3 label and witnesses lines, and the 159 record's
repaid-note extension — are the only ones, owned in the archive's
header; and the
header's old ARRIVAL-ORDER claim retired with it: the 2026-11-14
block had landed in append order against the index's newest-first
law). Sessions 140–150 moved verbatim to
[2026-11-10-s140-144-register-open.md](2026-11-10-s140-144-register-open.md)
and
[2026-11-11-s147-150-waves-land.md](2026-11-11-s147-150-waves-land.md)
at the 2026-11-12 cuts (the first cut rode the boundary's overdue
line; the second, the same day, split the archive at the 11-10/11-11
session boundary when the soft cap was re-armed).
Sessions 135–139m to
[2026-11-08--11-09-s135-139-parking-modernization.md](2026-11-08--11-09-s135-139-parking-modernization.md)
at the 2026-11-10 cut; sessions 131f–131i to
[2026-11-07-131-knot-cuts.md](2026-11-07-131-knot-cuts.md)
at the 2026-11-09 cut; sessions 128–134 to
[2026-11-06--11-08-s128-134-repayment.md](2026-11-06--11-08-s128-134-repayment.md)
at the 2026-11-08 cut; sessions 116–127 to
[2026-11-02--11-06-s13-repayment.md](2026-11-02--11-06-s13-repayment.md)
at the 2026-11-06 cut; sessions 108–115 to
[2026-10-31--11-02-read-arm-s13-boot.md](2026-10-31--11-02-read-arm-s13-boot.md)
at the 2026-11-03 cut; sessions 101–107 to
[2026-10-30--10-31-ck-isl-arc.md](2026-10-30--10-31-ck-isl-arc.md)
at the 2026-10-31 cut.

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

### Session 188 (2026-11-23): THE LABEL-VS-HEADING MATRIX BECOMES A TOOL — and its first run surfaces 64 dangling labels the hand pass could not see whole

The flight-freeze window's second session (22:52 →, ring healthy
at PID 26139 mid-lower `check/reprc.rho`, park projection
unchanged 10:40–12:40); tree CLEAN on arrival, ZERO libs/std
edits, no boot rebuild, the selfcli lock untouched.

**The matrix tool** (the coverage audit's own registered
candidate — "derived by hand, does not exist as a tool"): 
`tools/spec_cov.py` builds the matrix of spec sections (the
numbered `##`/`###` headings under spec/) against the fixtures'
`// spec:` label blocks, credits only file-prefixed citations
(`type-system §19.1`, plus the rare `§type-system 90` order),
counts the bare-§, roadmap/design-doc and no-section labels in
their own buckets, and reports two residual sets: the UNCOVERED
sections and the DANGLING citations — labels citing sections
that do not exist. `tools/spec_cov_expected.txt` registers both
sets with every row's channel annotated (fmt-goldens /
panic-rows / gate-leg / labeled-else / policy / gap — the
audit's own vocabulary); `--expect` diffs the live tree against
the registration and exits 1 on drift, the exact shape the
gate-leg wiring consumes (that wiring stays registered for the
post-release window, per the audit's own wording — the release
instrument is not touched mid-hold). `tools/spec_cov_test.sh`,
9 rows green (real-tree print + match, both drift sides,
dangling drift, malformed refusal, and a mini tree pinning the
parser: §§ ranges, §N-M paragraph form, subheads, the typo
order, bare-§, roadmap labels, dangling).

**What the tool's first run surfaced** — the hand pass's blind
spots, now measured: 18 distinct DANGLING section references
across 64 fixtures, in five clusters — the inference ladder's
`type-system §2.2` (22 fixtures: the let_infer + int_suffix
families cite a heading that never landed in spec/type-system.md;
syntax.md's §2.2 is Integer literals, a different file's law),
associated types' §30.1–30.5 and `#[repr(C)]`'s §31.1–31.5
(34 fixtures citing paragraph numbers whose subheadings never
landed — the laws live in the §30/§31 bodies), and the file
confusions (spec §17/§19/§20/§6.5 and syntax §20 → type-system;
`type-system §1.1` → spec §1.1; the `§type-system 90` typo
order). Plus three UNCOVERED rows the audit's channels did not
name: type-system §32.4 (the named-argument seat), §32.5 (the
T1 revision) and §32.6 (the roads) carry NO file-prefixed label
at all — candidate labeling gaps. All registered, none healed:
spec/ and tests/ stay byte-stable through the release hold; the
post-park fixture-label pass owns every re-point, and the
spec-heading decision (gain the subheadings or re-point the
labels) rides it.

The session's own lesson, recorded for the next freeze window:
an early uncapped-argument `gate.sh` invocation ran leg 1
(`make clean` + `make`) before being killed at the 55s alarm —
the no-boot-rebuild discipline bent by an unverified assumption
(the gate takes no leg argument). Damage contained and verified:
the running ring keeps its inode (unlink-safe), the rebuild is
byte-identical by the determinism law, git clean, ck-cache
untouched, ring progression uninterrupted. The structural guard
was re-run STANDALONE (its sh -c block extracted verbatim) —
green; no whole-gate invocation happens inside a freeze window
again.

### Session 187 (2026-11-23): THE W.ULC PROFILE ROW LANDS GREEN DOCS-FIRST — and the profiling itself finds the mac futex seat's lost wake (one immediate, registered for the park)

Arrived 20:54 with the ring flight healthy (relaunched 19:03,
PID 26139 at 99.8%, mid-lower past `std/fs` into
`check/lib.rho` at 208 fns — ON the deterministic curve, park
projected 10:40–12:40 against the 13:03 cap); the tree CLEAN
(nothing to review), the freeze law obeyed whole — ZERO
libs/std edits this session, no boot rebuild (leg 3 re-execs
`build/rho`/`rho-self`), no writes to `build/ring` or the
selfcli channel (the lock held by the flight the whole time —
the staged mirror, 186's own flight-safe twin, carried every
self-road probe; the transient `zz_mirror.rho` driver verified
gone after each use). The actionable open row inside those
laws: W.ulc's profile-first registration — "nothing starts
before the profile row is green."

THE PROFILE LANDED as [`../design/ulc.md`](../design/ulc.md)
(330 lines) + `tools/ulc_probe_c.sh` (the reproducible host
probe: call 1.2ns, cooperative switch 6.6ns — the complete
AAPCS64 park, call-class, ~1/15 the cheapest syscall, ~1/1850
of a thread birth+death — ulock floor 100ns, pthread
create+join 12.2µs) + three staged-mirror rho probes (spawn+join
~94µs end-to-end on the shipped mac seat). All five registered
questions answered on the numbers: the switch seats per lane
(arm64's 21-word park measured; amd64's SysV set; the
window/frame-chain laws carried), the scheduler DECIDED
cooperative-deterministic-single-runner with thread-affine
tasks (work-stealing rejected by the profile's table — the
mission's determinism; the revisit condition registered), the
RC table (a switch is NOT a release point; a task death is —
the birth rides the +1-move law, the death tail runs drops on
the dying stack), the native fuel answer (yield points are the
only scheduling points; `RHO_TASK_FUEL` a test seat; no
preemption claim), the fork relationship (compile lanes stay
fork, lawed both directions), and the wasm answer
(wasi-threads refuses ulc by name — the interlock's shape).

THE PROFILE'S OWN FINDS, all three registered on the W.ulc row
(ulc.find-a/b/c): **find-a (P1)** — `k.futex_wake`'s op word
`0x102` targets `UL_UNFAIR_LOCK`'s queue while `k.futex_wait`
parks in `UL_COMPARE_AND_WAIT`'s: the mac wake NEVER delivers,
every blocked §27-2 cycle pays the full 50ms bound, and no
fixture can see it (the bound folds timeout to true; the real
sync rides join). Found by the rho probe's ~50ms handoff, then
pinned on the host with the seat's own raw-svc shape
(`wake102_ms 3001.0` vs `wake101_ms 101.8` — the experiment
also re-derived the arm64 class bits `0x02000000` the seat's
movk16 embeds, after two shim-shape false starts). The fix is
ONE IMMEDIATE (258 → 257), frozen with libs/ until the park;
the pin set (probe legs + a handoff-latency row riding the
fix's own commit) registered. **find-b** — the spawn table is
64 births per process LIFETIME (join never frees; the probe
hit the defined panic mid-loop at exactly the 65th) — the
settled law is NOT new (spawn_slots_test's own comment records
the no-recycle protocol and the recycling reconsideration
item); the row adds the empirical confirmation and the two
missing pins (the over-limit panic path; the >3-live-thread
fan-out shape), and the ulc handle law adopts recycling by
design. **find-c** — `std.time` refuses on mac
native (E1's clock-anchor wall; the mirror refused the probe's
first shape by name) — the ulc window's registered
prerequisite. The linux lanes inspected clean (the real
futex(2) WAIT/WAKE pair — no queue-mismatch class).

THE COVERAGE AUDIT (the session's second directive): the
threads/sync family whole (11 fixtures — park lanes, contention
serialization, capture/mut parity, slot within-limit, timeout
fold, mismatch half, allocator races, nested closures: dense
and disciplined) plus the suite-wide convention sweep (diag's
317 `// expect:` refusal rows; the runtime-panic pin form
`// exit: 101` + `// err: panic:`; std/time's edges; std/native
housed in tests/ir). THE ONE SYSTEMIC HOLE, named: no row
anywhere discriminates a DELIVERED wake from a timeout fold —
latency-shaped pins are absent from the concurrency family,
which is exactly how a P1 sat green through every gate. Three
pins registered on the row (handoff-latency with find-a's fix;
the over-limit spawn panic — pinnable green today via the
exit-101 convention; the >3-live-thread fan-out), all riding
the post-park window with the fixes (they move the superdiff
count).

THE EVIDENCE SET RE-VERIFIED GREEN on the committed tree at the
session's tail (environment-drift catch, all boot-road legs —
no lock, no rebuild): boot --selftest 2555/0, the CLI goldens
15/15, astparity 332/332, fuzzleg 506/506, the conformance map
no-empty-rows, the port map rewritten byte-identical (a clean
git status after the run — its own green row), both new probe
tools clean-room re-run green (the C probe from a wiped build
dir: consistent numbers, wake102 3001.0 vs wake101 105.0), and
the external-engine oracle whole: `wasmtime_leg` corpus 45/45,
threads leg 6/6 (the retraction's confirmation at scale), the
spawn leg's BOOT-road rows clean — its 8 self-road rows timed
out on the flight's held lock, the expected flight artifact,
not a defect (they ride the park's release verification with
every locked-channel row; the tool correctly reports them
not-clean while the lock is held). The superdiff row
was deliberately NOT re-run (it wants the self road through
the locked channel) and stands UNMOVED at its registered
650/0/19. Find-a's fix line pinned for the landing session:
rt_arm64_mac_sync.rho:243. Also repaid in passing: design/sync.md's acceptance
item 4 said OPEN for E2's native seats months after they
landed — the doc-honesty tail closed in the same commit.

THE REFUSAL-MATRIX PASS (the audit's second leg): every major
spec section diffed against the diag family's `// spec:`
labels (304 labeled fixtures). The residual "no diag row"
sections all resolve to other channels on inspection — the
panic catalog rides the exit-101+err fixtures, fmt's refusals
ride the fmt goldens, the never-list (§9.3) is a registration
law enforced by the gate's docs-consistency leg, the reserved
tokens are pinned (`null_keyword_test`'s `// expect: 'null'`),
and the protocol/policy sections (spec 10-12) law no refusals.
One observation registered, nothing built: the label-vs-heading
matrix this audit derived by hand (spec headings vs fixture
labels, file-prefixed) does not exist as a tool — a candidate
gate leg for a later window, recorded here; type-system §18's
label absence is a labeling note (its shapes pin under §7/§2
labels), not a proven hole.

The method notes for whoever lands the fixes: the rho probes
are now REPRODUCIBLE — `tools/ulc_probe_rho.sh` (committed with
this session) regenerates the three variants, builds them
through the mirror on any road (`--mac` default, `--docker` for
both ELF lanes), and prints the per-op costs (the handoff row
collapses from ~50,000,000ns to µs-class the moment the
one-immediate fix lands — the fix's own before/after pin);
earlier in the session the probes ran from /tmp by hand (not
fixtures — no registered count moved; the
superdiff stays 650/0/19 for the release verification); the
probe timing is external min-diff over 200 runs (find-c's
consequence); the C probe's switch leg needs
NOINLINE (an inlined switch parks the wrong link register —
wedged the first draft); the mirror's native artifact needs a
manual chmod without `--run`.

THE LINUX LANES AND THE WASM ROAD JOIN THE TABLE, measured not
inspected: `self_mirror.sh` gained `--target=native-arm64|
native-amd64` (the additive ELF pass-through to
`driver.build_native`, the existing mac/wasm paths untouched,
tested by the six builds + runs below), and the same probe
shapes ran under the docker seats (alpine:3.20, 200 runs per
variant, container startup amortized; amd64 under emulation on
this arm64 host): arm64-linux spawn+join 35.0µs / handoff
37.4µs; amd64-linux 65.8µs / 29.7µs — **the linux futex wakes
DELIVER on both ELF roads** (µs-class, three orders under the
mac lane's bound-bound handoff), upgrading find-a's linux
exemption from inspection to measurement in the doc. The
FOURTH road then joined: wasm-threads (boot's own
`--target=wasm32-wasi-threads` under the external engine with
`-S threads`) at 34.9µs / 40.1µs — the engine's
memory.wait/notify wakes deliver too. A hypothesis TESTED AND
RETRACTED on the way: wasmtime_leg's threads leg looked
short an `-S threads` (the probe's spawning module cannot
instantiate without it) — but the leg's six lang fixtures
carry no thread-spawn import and run clean both ways
(verified 6/6 before and after), the spawning fixtures ride
spawn_leg which already carries the flag; NO defect, the
tooling healthy — recorded so the next session does not
re-chase it. Ring still healthy at the session's docs cut;
the release verification on the park is untouched by this
session.

### Session 186 (2026-11-23): THE RING CHILD'S FUEL-CEILING DEATH — the release held whole on the contingency's own orphan-dies branch; the deferred five land; the ring re-armed

Arrived to the armed tree (183's pre-written release docs in
the working tree, the ring expected parked at its 02:52 cap)
and found the orphan truth instead: the ring child's flight
DIED at 03:19 — `wasm trap: instruction budget exhausted`, 2^44
instructions gone mid-lower at the LAST module
(isel_emit_arm64, 1815 fns in), no artifact anywhere
(build/ring/ and libs/compiler/ both bare of
zz_selfcli.mac-arm64), dist still 0.3.0's, no v0.4.0 tag. The
13h cap's alarm had killed only the sh wrapper at 02:52:44 —
`cap` execs the wrapper, the wrapper runs the interpreter as a
child — and the interpreter flew on as the orphan for 27 more
minutes until the FUEL ceiling took it. The finding that
matters: the fuel (2^44, hardcoded in leg 2), not the time
cap, is the binding constraint at the 0.4.0 tree size — the
0.3.0-flight-sized budget no longer covers the grown compiler
(lower alone now burns past it). The contingency note's
orphan-dies branch executes, whole: the release HELD (the
pre-written docs rewritten to the truth — G6 open, the
evidence line stands, the cut re-armed), leg 2's RHO_FUEL
rides RHO_RING2_FUEL in the ring script (2^46 at the relaunch,
4x headroom over the measured death; the five's edits moved
the vintage, so the consult re-runs cold — the ~20-minute
check phase re-rides, observed live: ck-from-cache (0 of 169)
at 19:26:05), the
deferred five land as 0.4.x-dev commits (each self-side
alone, no boot C edit; their landing re-registers the
superdiff expectation 647/0/19 — the two companion
fixtures ride the count), and the ring relaunches
before the window end — the release lands on its park, next
session.

THE DEFERRED FIVE LANDED, five commits, every fix self-side
alone (W.0.4x.diag5): (1) bounds_dispatch_miss — the tvar
method-miss leads with boot's generic row ("'W' has no
methods", check_call.c's fall-through), the old "for the type
variable" text was self's alone; (2+3) ffi_c_managed +
ffi_c_payload_enum — the driver's decl-level wasm scan rides
BEHIND check_all, boot's own order (the seat check answers
first, the selector row second; the reorder makes a data_ptr
mint's facts-table split fire first on BOTH roads — verified
boot agrees — and the elfdyn native148 row gains the
dual-accept the native115/native140 rows already carry);
(4) map_key_clone_bound — the bounds verify AT THE
INSTANTIATION: instantiate_with consults bounds_ok on the
fn's own gparams AND the owner decl's (an owner-grafted
method rides the struct's own bounds, boot's mfn graft
shape) BEFORE the clone's re-check, with boot's exact named
tail ("(required by the bound on 'K')") — closing the
UNUSED-BOUND ACCEPTANCE HOLE (the companion
generic_bound_ord_test: an Ord bound on a plain struct
through the method lane — boot refused it, self once
accepted it) and pinning the positive side
(map_struct_key_test: a struct key through its hand-written
Eq/Hash/Clone family); (5) match_close_comma — the block's
close expect speaks behind a failed statement at a stray ','
(boot's recovery cascade, the two-row string, battery_stmt's
new exact-eq pin). Verified per the scouting note's recipe:
the five fixtures' superdiff rows green one by one, boot's
`rho test tests` whole (667/667, the suite's +2 the
companion fixtures), the batteries green (elfdyn 18/18,
macho_dylib 10/10, front 59/59, stmt 50/50, irgen 8/8, ir
14/14), astparity 330/330 (the parser edit is error-channel
only, AST-neutral), fmt fixpoint clean on every touched
file — and the stock superdiff re-registers the expectation
647/0/19 (the five red rows now green + the two
companion fixtures, the release's
evidence claim rides the full parity again); the
coverage tail's three later fixtures carry the count to
its FINAL 650/0/19 (re-confirmed on the committed tree
at 20:40, all three new rows green both roads).

THE FLIGHT LEDGER's own honesty row: the first relaunch
(18:54:14) was KILLED at ~19:00 — a coverage audit mid-flight
found the two-row comma law needed a refinement (the block's
close expect rides ONLY the statement-start comma; a
mid-statement comma's boot row 2 is the form's own ';'
expectation) and the edit touched libs/compiler/parse/pexpr.rho
WITH THE FLIGHT IN THE AIR — the no-edits-during-flight law
broken once, the flight uncertifiable the moment the bytes
moved (its module reads' vintage unknowable). Killed, the
refinement verified against boot on all four shapes + the
rebuilt mirror (b8123ce, battery_stmt's pin intact, astparity
332/332), and the ring relaunched from the clean committed
tree at 19:03:07 (RHO_RING2_CAP=64800 → cap 13:03 Nov 24,
RHO_RING2_FUEL=2^46; leg 1 green, leg 2 flying). THE LAW,
sharpened: the flight freezes libs/ AND std/ from launch to
park — not even uncommitted refinements; the coverage tail
(0f6c20c's three fixtures: the managed RETURN seat, the nested
Vec-key application, the transitive tvar-carrying bound) was
verified through the STAGED MIRROR under wasmtime (the selfcli
channel rides the flight's lock for its whole duration — the
mirror is the self road's flight-safe twin) and the bench
table re-measured on the candidate tree (G1's bars hold:
rho/rust 1.1x–2.9x, checksums agreeing across all three
columns).

THE CONTINGENCY NOTE, preserved verbatim (the release's
pre-registered decision tree, written before the 02:52 cap;
the orphan-dies branch is the one that fired):

> # Ring cap-death contingency wording (the orphan truth) — v2
>
> If RING-EXIT!=0 at 02:52:44 AND the orphan interpreter (PID 29380)
> keeps flying and later writes libs/compiler/zz_selfcli.mac-arm64:
>
> 1. DO NOT kill the orphan. Watch for the artifact + interpreter exit.
> 2. On artifact: mv libs/compiler/zz_selfcli.mac-arm64
>    build/ring/zz_selfcli.mac-arm64 && chmod +x, then
>    `perl -e 'alarm shift; exec @ARGV' 1200 ./tools/native_ring.sh
>    --skip-child` — legs 1+3+4 over the parked child (the release
>    verification's own form, the 0.3.0 law).
> 3. Green → proceed release; NARROW the three ring claims:
>    - register G6 cell: "the ring child parked" → "the
>      ring child's flight died at its 13h cap inside lower; the
>      cap-killed interpreter flew on as the orphan the N1.x
>      ledger names (the 0.3.0 flight's own precedent); the
>      artifact parked at HH:MM and the ring's CI form
>      (--skip-child, legs 1+3+4) verified it green whole"
>    - session-183 entry: same narrowing, one sentence.
>    - tag msg: "the ring child parked, legs 1-4 green" → "the
>      ring child's artifact landed through the cap-killed
>      orphan flight; the ring's CI form (legs 1+3+4) green over
>      it"
> 4. If the orphan DIES without artifact: HOLD the release whole;
>    the five fixes proceed as 0.4.x-dev commits; relaunch the
>    ring RHO_RING2_CAP=64800 before window end; the release
>    lands next session on its park.

THE FLIGHT'S PROJECTION + THE ORPHAN-PARK RECOVERY LAW (written
for the next session, 2026-11-23 20:30): the relaunch's lower
progress is byte-deterministic against the dead flight's (113
fns at ty/lib.rho on BOTH logs at the same module point); the
dead flight averaged ~139 fns/h over its 13.1h of lower (1815
fns, 118 modules), so the live flight projects lower-complete
~08:40 Nov 24 and — with the 0.4.0-size isel+emit tail UNMEASURED
(the dead flight never reached them; est. 2-4h) — a park between
~10:40 and ~12:40, against the 13:03 cap. THE RECOVERY LAW if
the cap fires first: the alarm kills only the sh wrapper — the
interpreter orphan continues on the 2^46 fuel ceiling (~54h of
headroom, four times the flight's whole budget) and WILL still
write libs/compiler/zz_selfcli.mac-arm64; the next session's
FIRST act is to check for the artifact (do NOT relaunch on a
dead-wrapper log alone) — on artifact: park it
(build/ring/zz_selfcli.mac-arm64, chmod +x) and verify with
`tools/native_ring.sh --skip-child` (legs 1+3+4, the 0.3.0
release-verification form, the contingency's own branch-2/3
wording); only an orphan dead WITHOUT artifact (fuel, a wedge)
re-enters the hold branch. The live rate's first hour read
~113 fns/h — slower than the average through the session's own
background verification competing for CPU; the machine quiet,
it rides the deterministic curve.

THE CANDIDATE TREE'S OWN EVIDENCE ROW (the flight-safe set,
every leg green on the committed tree the ring is compiling):
the stock superdiff 647/0/19; boot's `rho test tests` 667/667;
the batteries elfdyn 18/18, macho_dylib 10/10, front 59/59,
stmt 50/50, irgen 8/8, ir 14/14; astparity 332/332 (the
refined parser AST-neutral); typarity 229/229 (the consults
add refusals, not type shapes — --dump-types untouched);
the CLI goldens 15/15; the conformance map no-empty-rows;
boot's --selftest 2555/0; fuzzleg 506/506 truncations defined
(both compilers); BOTH determinism canaries byte-identical
(the self canary wasm-valid — today's whole arc is check-side
and error-channel, zero emission drift, no re-pin owed); and
loop_audit clean over the core lanes (the no-hang guard).
The gate's remaining legs (the threads-profile family, the
docker seats, 15/15b/16 on the parked child) ride the next
session's release verification on the park.

### Session 183 (2026-11-22): G6's evidence day — gate #4 green whole, the superdiff final on its registered expectation, the release armed on the ring's park

The release day, one session. Gate #4 (the post-886aeb2 tree —
the fmt fixpoint heal was #3's only red) flew GREEN WHOLE
13:12:57→13:52:35, 39m38s, zero red legs (15/15b/16 skipping
loud on the missing parked child, the law's own skip; leg 4 —
the tier-B drift seat — clean through lowcall.rho's heal). The
superdiff final landed ON ITS REGISTERED EXPECTATION: 640 pass
/ 5 registered-red / 19 harness skips — the deferred five's
refusal parity (the class owns the 0.4.x follow-up), and the
pipelines heal VISIBLE in the count: 182b's 639/6 became
640/5, pipelines_test now builds and runs byte-identical on
both roads. The ring child re-flown the same minute
(RHO_RING2_CAP=46800, the ~8h interpreted self-rebuild killed
once at leg 1 for the pipelines heal, relaunched 13:52:44)
and the release ARMED on its park: the release docs (the
README status line 0.3.0 → 0.4.0, the TODO map row, the
roadmap closures, G6's cell, this very entry) pre-written in
the working tree to ride the release commit the moment the
child parked — the contingency note registered both park
branches (the orphan-artifact verification form and the
orphan-dies hold) against the 02:52:44 cap. THE PARK NEVER
CAME: the child's wrapper died at the cap's alarm, the
interpreter orphan flew on, and the fuel ceiling took it at
03:19 (session 186's entry above owns the forensics and the
hold). The map's open rows stand: N1.x's linux tail, W.ulc
(profile-first), W.0.5 (windows) — and the 0.4.x follow-up's
diag-wording five, now landing ahead of the re-armed release.

### Session 182b (2026-11-21): THE SUPERDIFF ARC — G6's own leg flies after months and catches a real correctness defect; the threads class lawed, the pipelines row healed, five wording rows deferred by the register's own rule

G6's evidence line ("the final gate + ring + superdiff whole")
flew the superdiff for the first time since the register opened
— and the flight earned its place: 16 red rows in two classes,
one a REAL correctness defect. THE FIRST CLASS (11 rows, the
harness's own gap): E2's threads family (the Mutex/RwLock/
Channel seats, the futex rows, the nested-closure and pipelines
consumers) refuse the PLAIN build profile on BOTH roads by
D19's law — the harness knew three name rows (atomic_slot,
shared_cell, spawn_join) but not the eleven newer ones; the
heal is STRUCTURAL (both roads' refusal with the named diag
skips with the counter, the name list cannot rot again).
THE SECOND CLASS's first row was NOT wording at all:
pipelines_test — the SELF LOWERER refused what boot builds
("'map' does not resolve uniquely here"). THE ROOT, measured
with a candidate dump at the ambiguity seat: the prelude's B2
method groups (Option.map, Result.map) key their SIMPLE names
into the pre table, so a free call to any same-named import
gathers them as same-arity generics beside the real candidate —
three generics, the tie-break refuses. THE HEAL is two laws in
the lowerer's free-call lane: the checker's own uniqueness law
at the candidate pushes (an item-imported fn the module table
already registered rode twice) and THE METHOD-ROW FILTER — a
prelude row whose first param is 'self' never joins the FREE
lane (dot syntax owns it; UFCS is §9.3's never list). An
elimination-by-unification draft was tried first and REVERTED
(the tie-break may not re-enter expr_ty — the fn-value arg's
typing panics on the re-run; the replay's own want-threading
was not enough); the filter is the surgical law. Witnesses:
the minimal repro green, pipelines_test E2E IDENTICAL across
both roads (byte-for-byte stdout), 117/117 across the touched
lanes (front/stmt/irgen). THE DEFERRED FIVE, by the register's
own rule: bounds_dispatch_miss, ffi_c_managed, ffi_c_payload_enum,
map_key_clone_bound, match_close_comma — every one REFUSES on
both roads (the safety property holds); the drift is the diag
TEXT/refusal-order parity (session 140's registered family,
2026-11-10: "the diag-row misses in superdiff's self lane all
trace to it"), five rows registered as the 0.4.x follow-up's
own class; the release's evidence claim narrows to the refusal
parity, the wording parity rides the registered rows.

### Session 182 (2026-11-21): THE AMD64 TWIN — the open question's verification heals three latent defects on the .so road; G6's cut begins

G6's tail-zero audit left one standing question from session
181: whether the amd64 isel's kernel bodies keep the SysV
callee-saved discipline (the .so thunk a pure tail-jump, the
bodies free to burn rbx/rbp/r12-r15 under the exec roads'
base law). THE ROW: the dlnx smoke's register-harness leg —
`tests/ir/native153.rho` (an allocator-carrying export, the
arm64 twin's own carrier) + `native153_consumer.c` (alpine's
own gcc compiles a consumer that pins the SysV integer
callee-saved file — rbp, rbx, r12-r15; every xmm is VOLATILE
on SysV, the Win64 xmm6-15 law is not this platform's — in
ONE self-contained asm block around the call; compile law:
-mno-red-zone, the block calls inside asm) — run under docker
amd64 against the built .so.

THE ANSWER WAS NO, and the verification's first flight peeled
THREE latent defects, one per flight, every one real on the
first touch: (1) dlopen itself SIGILL'd — the writer's amd64
CELL PATCHES stamped the head's disp32 AT the lea's first
byte (destroying the opcode) and computed both patches'
displacements without the coff base — the load-time road had
flown green BY ACCIDENT (the mis-pointed cell read the
dynamic table's nonzero bytes and every thunk skipped the
init lane; the bisect pair: old-exec+new-so red, new-exec+
old-so green). (2) with the patches healed, the warm call
died at call *0 — the dlinit head RETURNED at its own
cell-store, so the statics and walker fills sat DEAD past
the ret and the window's walker table stayed zero (the
RC-drop's dispatch read window[id*8] == 0; the arm64/mac
head never had the hole — its epilogue sits AFTER the fills,
lib.rho's own law, now the amd64 twin: the head/tail split,
the fills running INSIDE the initializer). (3) with the
fills running, the harness came back red on the file itself:
rbx returned a window pointer, r12 a kernel-live 0x80 — the
old pure tail-jump thunk; the heal parks the integer file
around a CALL through to the body (the 16-grid pad push, the
mirror unpark — the first draft's final pop was a PUSH, the
stack unwound to garbage, caught at the disassembler in
minutes), the row 23 -> 46 bytes. THE METHOD'S OWN LESSON,
twice more: the prologue's hand-pinned rel8 branches were
traps of the same widening class — the probe-absent path
landed 2 bytes into the widened winfail jmp (the CTOR's own
first run!), the probe-present path 8 bytes short of the
cellstore (the load-time road's every entry — the n144x exec
spun at 99% under rosetta, the stuck container the tell) —
every branch in the prologue now rides the LABEL-RESOLVED
rel32 forms, and the cold lane (a zeroed cell, the thunk's
mid-call self-init through the present probe) has its own
repro (flight-proven green). The consumer harness itself
learned two laws: -mno-red-zone (the first flight died at
rc=132 — a red-zone-keeping compiler parks live state below
rsp where the call's frame lands), and the integer-file-only
scope (the xmm lanes of the first draft were a false-red
class — SysV makes them volatile).

Witnesses: the register harness clean (regs ok, the burn
sums exact, warm-up 46 + pinned 261), the cold-lane repro
green, the FULL dlnx smoke green on both ELF roads with the
new leg (the loader lanes, the load-time binding through the
healed thunks, the static merge, the variadic tail, the
callback seat, libz), battery_elf_dyn 18/18 (the thunk-band
and cellstore-patch pins re-seated on the healed bytes),
battery_native 36/36 (the exec roads byte-identical — the
dlinit==0 emission untouched by construction),
battery_macho_dylib 10/10, fmt fixpoint on every touched
file. W.ffi-native's TODO row flipped closed with D2's
record (session 181's own landing, the index row overdue);
the open twin's full record lives in interop.md's D2f cut 3.
Next: G6 whole — the version flip, the final gate, the ring
child flight, dist, the tag.

### Session 181 (2026-11-21): THE SANITIZER ROW — the design doc's item 6 lands, and its first flight heals a real ABI defect; D2 CLOSED WHOLE

The day opened as G6 prep: the docs tail committed (the 0.4.0
RELEASE.md rewrite, the syntax register synced to the landed
truth, the cli golden re-pinned, the port map regenerated), then
the file-size law's one standing violation — iselh_sel.rho at
2,014 — repaid by THE ENTRY CUT: the entry-stub family moved
VERBATIM to iselh_entry.rho (301 lines; the pm_* seam was
measured and rejected — iselh_sel's vmove twins call into it, a
use cycle), the seed canary byte-identical, battery_macho 32/32.

Then the G6 tail-zero audit walked the checklist and found the
design doc's item 6 — "cross-check C layout and callbacks with
sanitizers where the host toolchain provides them" — never
landed. THE ROW: both standing consumers (the plain export lane
and the callback lane) re-compiled under ASan+UBSan and run
against the same artifacts (the dylib smoke's new leg 9; UBSan
unrecoverable so a row fails, not prints; detect_leaks=0 — leak
attribution across an uninstrumented dylib is not this row's
law). THE FIRST FLIGHT WENT RED — and the red was REAL: the
callback consumer sorted nothing under ASan.

THE BISECT LADDER (all reproducible, no sanitizer needed at the
bottom): the plain lane clean under ASan; UBSan clean on both
lanes; a pure-C control dylib clean (not an ASan artifact); the
window-free comparator clean; a plain internal call clean;
Vec.default alone sufficient — the allocator path is the
carrier. THE ROOT CAUSE, measured by a C harness that reads the
callee-saved file across one comparator call: the dylib thunk
parked x27/x30 alone, but the module's kernel bodies treat
x19-x28 as the runtime window's own file (the exec roads'
callee-saved base law, where rho owns the process whole) — the
comparator burned x19/x20 without saving them (x19 became
window+0x10548). A plain C host that keeps no callee-saved state
across the call never noticed; an ASan host does. The day's
second symptom — a %p variadic call crashing inside libSystem —
was the SAME defect (printf's internals ride x19/x20), proved by
its disappearance after the heal.

THE HEAL: the thunk parks the COMPLETE AAPCS64 callee-saved set
(x19-x28, x30 beside xzr, d8-d15) — ten stp pairs, rows 44 ->
116 bytes, both arm64 dylib roads (mac + the ELF .so lane, one
band builder). The fix's own two flight finds, each healed the
moment the disassembler answered: the cbz's cold-lane distance
(16 -> 52) and the unpark's mirror order (x30's pair pops
BEFORE x27's — the park pushed it after). THE OPEN TWIN: the
amd64 .so thunk is a pure tail-jump that burns nothing itself;
whether the amd64 isel's kernel bodies keep the SysV callee-saved
discipline is the standing question (registered in the D2f
record; its verification rides the docker legs).

Witnesses: the register harness clean across the file, the ASan
callback lane sorted, the full mac dylib smoke green through leg
9, the docker dlnx smoke green on both ELF roads (the .so lane's
thunks + callbacks under musl), battery_macho_dylib 10/10,
battery_macho 32/32, the seed canary byte-identical (the wasm
road never reads the band), fmt fixpoint. D2 and W.ffi-native
CLOSED WHOLE; G6 is the register's last open row.

### Session 180c (2026-11-21): THE MAC SYSTEM-DYLIB ROW — the by-name fallback, libSystem generalized to a named cache-only library

The D2 register's last open D2 surface (the mac road's libz
dep). THE LAW: modern macOS seats its system libraries in the
dyld shared cache alone — /usr/lib/libz.1.dylib has NO on-disk
file (a dangling symlink), so the trie-reading --dylib row
cannot apply; but libSystem's own bind is ALREADY a by-name
fallback with no probe (the implicit last ordinal answers every
unowned extern "C" symbol — a miss dies at dyld load). The
--system-dylib=<load-path> row GENERALIZES that fallback to a
NAMED library: an LC_LOAD_DYLIB row for the path verbatim
(before libSystem's own), every extern no earlier --dylib row
owns binds at its ordinal, NO file read (deterministic,
cache-friendly); the miss story is dyld's own load refusal —
identical to a misspelled libSystem symbol today. THE
THREADING: build_native_os_dl_s (the 8-arg shape keeps its
standing — 34 callers untouched; the 2-twin wrappers carry the
named rows), the dyl_rows seat claims the unowned wants per
named row in order, the SYSTEMDYN selfcli row (the wrapper's
arm + boot's own --system-dylib flag threading the delegation;
the wasm and ELF lanes refuse the row by name at BOTH doors).
Witnesses: the dylib smoke's leg 8 (the standing libz vertical
proof — native150's 300-byte pattern through compress2/
uncompress — on the MAC HOST, rc=0, plus the amd64 lane's named
refusal), battery_macho_dylib 10/10 (the system-dylib row: the
named path rides before libSystem's in the image, the build
deterministic, the ELF refusal by name). With it D2's
registered surface is WHOLE — G6 (the release cut) is the
register's last open row.

### Session 180b (2026-11-21): THE DYLIB-CALLBACK ROW — fn_sym through the export-thunk machinery (the driver IR scan + the band's callback thunks + the mint re-point)

The D2 row's first open tail after D2e closed. THE SEAT: the
dylib road's fn_sym mint no longer refuses — the DRIVER'S IR
SCAN collects every SymAddr mint (first-seen, deduped) and the
BAND BUILDER seats a CALLBACK THUNK per minted fn (the export
band's own 44/23-byte shape — the park + the base-cell reload
+ the bl — appended after the export rows, its marker rows
riding the same channel; a name an export row already owns
rides that row's thunk, no duplicate bytes; the fn's own symtab
row keeps its body offset — the backtrace's names stand).
THE MINT RE-POINT: the isel emitted the mint's far-pair
against the fn's LABEL (the band's base is unknown at isel
time); the builder alone knows both offsets, so the re-point
rides beside the band — a byte scan matching the mac
ADRP+ADD far pair, the ELF road's single ADR (its ±1MiB law
refuses by name), and the amd64 lea r10 rel32, each by opcode
mask plus the EXACT resolved target (walker fills and fn-value
seats never collide). THE EXPORT SIGNATURE SEAT widened: ptr[T]
params now export — the driver checks each export against the
CHECK graph's c_lane_seat_ok (the managed struct still refuses
by name, the same text; the IR lane alone cannot tell a ptr
from a struct reference — both seat Ref), the C header
spelling "void *" and the Rust twin "*mut core::ffi::c_void";
the macho writer's pairing check relaxed to two-per-thunk
(every export's pair present, the count even). FLIGHT FINDS:
rho big literals default to i32 and truncate silently in
bit-mask contexts (the anchors `as i64` on every 2^31+
constant), and two hand-computed decimal masks were wrong by
0x300/0x7C00 — the diagnostic method (a standalone probe
feeding the helper the flight's exact bytes) settled it in
minutes. Witnesses: native152 (the exported rho_sort hands its
window-TOUCHING comparator — a Vec allocation per comparison —
to libc qsort through fn_sym INSIDE the dylib; a mint that
skipped the thunk dies in C's entry), the smoke's leg 7 (the
C consumer asserts the exact sorted bytes on the mac host),
battery_macho_dylib 9/9 (the mint re-point's three ISA shapes
on synthetic bytes — the patch lands on the exact-target pair,
never a decoy; the ADR's range refusal; the two-per-thunk
re-pin), battery_elf_dyn green. D2's remaining surface: the
mac-system-dylib row, then G6.

THE SIZE LAW'S REPAYMENT rode the same hour: native_dl.rho
(2,007 at HEAD, 2,179 after the row) split along its one real
seam — the two ELF roads (the .so artifact + the exec/static
roads, amd64 and arm64-linux whole branches) moved VERBATIM to
driver/native_so.rho as build_elf_amd64/build_elf_arm64 (a pure
move: every outer local the bodies read is the fn's own
parameter under the same name; the mac road and the shared
preamble stay), native_dl at 1,802. The same commit seats the
empty-install_name guard at the beside twin's own door (a
battery row's first successful .so callback build had written
./.h ./.pc ./.rs at the tree root — the row's install_name was
the empty string inherited from the refusal-era pin; the
battery row now names /tmp/zz_cb149.so).



### Session 180 (2026-11-21): D2e CUT 3's LOCKING HALF — THE .pc-LOCKING ARC (rho.toml's [native] rows, rho.lock's [[native]] rows, the hermetic digest law; D2e CLOSED)

The register's last open D2e tail: the lockfile's native rows +
rho-pkg's consumption of the .pc row. THE MANIFEST: rho.toml's
`[native]` section — `name = { dylib = "path" }` (the library
file itself; system libraries referenced in place, never
vendored or fetched — the no-network law) or `name = { pc =
"path.pc" }` (rho's generated metadata from cut 1: THE SONAME
ROW DERIVES the library beside the .pc — the --dylib
derivation); sorted-by-name law, eight named refusal rows
(unknown key, both dylib+pc, no source, illegal name, std,
duplicate, a dep table in [native], a native table in [deps]).
THE LOCK: `rho pkg lock` writes `[[native]]` rows — name,
source as written (dylib:/pc:), soname (through the .pc when
the row rides one), sha256 over the CONTENT bytes (the `shasum
-a 256` shape — cross-checked against the system tool in the
test), size — deterministic, the digest moves with the
content. THE BUILD: `rho pkg build --target=native-*` resolves
the manifest rows (absolute, realpath'd; a CLI --dylib row
wins the dedup) and threads them through boot's delegation —
boot's OWN `--dylib=` flag lands with this cut (repeatable,
order-kept, forwarded as DYLIB rows on the selfcli channel;
refused by name on the wasm road and every non-build verb).
THE HERMETIC LAW: every locked [[native]] row re-resolves and
re-hashes at build time — a moved, changed, or lying library
refuses by name (exit 2, "digest mismatch"); a [native]-row
manifest on a wasm-target build refuses ("rides
--target=native-*"); the package discipline never mistakes a
[[native]] row for a package (the vendor/ law keeps its own
blocks).

TWO LATENT DEFECTS the leg's first flights healed (both
pre-existing, both exposed by the FIRST link-time exec consumer
of a rho-built dylib — no E2E had ever ridden that road):
(1) THE READER'S LAZY-PAIR READ — dylib_row's LC_DYLD_INFO_ONLY
branch read the trie at +32/+36, the LAZY-BIND pair; the export
pair rides at +40/+44. Every earlier E2E read clang-built
libraries (which carry the modern LC_DYLD_EXPORTS_TRIE at
+8/+12 — the correct other branch) and the battery's synthetic
fixture rode the same modern branch, so the classical branch
answered an EMPTY export set, every symbol fell to libSystem,
and dyld died "Symbol not found" at exec. Healed + pinned (a
battery fixture whose lazy pair deliberately names garbage, the
trie at the export pair). (2) THE WIDE-WINDOW LAW — the mac
exec's window establish maps 4GiB+1KiB hintless and aligns x27
UP to the next 4GiB line; once a rho dylib's own window rides
the process the kernel's hintless placement stops landing
aligned (measured live: 0x404000000, an 0xFC000000 align-up
distance) and the pool write [x27+0x7F000000] fell OUTSIDE the
mapping — SIGSEGV at startup. The --dylib-carrying exec (and
the mac dylib initializer, its own second-dylib future) now
maps the WIDE 8GiB+1KiB window (every possible align-up
distance plus the window's 2GiB span fits); the plain exec's
bytes are UNCHANGED (the law's top half rides the caller's
flag — mn_window_establish's third parameter).

Witnesses: pkgtest's native_manifest + native_lock_rows +
native_build_rows (round-trip, the sorted law, the refusals,
the system-sha256 cross-check, determinism, the CLI laws —
selftest 2,551 green), the battery's lazy-pair fixture row, the
dylib smoke's leg 6 (the mac117 artifact's own .pc consumed by
a package through `rho pkg build`, the exec answering "pkg lock
ok", the corrupted library refusing the next build by name).
D2e CLOSED whole (cuts 1-3); D2's remaining surface: the
dylib-callback row + the mac-system-dylib row, then G6.



W.0.4.0h CLOSED first (row 7's executable C-ownership/callback
pin rode the callback seat's fixture — the decision table's
last open evidence cell). Then the C lane's first REAL library:
zlib. THE READER'S NEW BAND: alpine's libz ships DT_GNU_HASH
ALONE — the dep reader's want-coverage walk knew only the SysV
DT_HASH nchain seat and answered "carries no export table";
the reader now performs the GNU lookup itself (the name's
5381/33 hash, the bucket word, the chain walk to the low-bit
terminator, full names compared — the hash alone is not
identity). THE CONSUMER: `--dylib=<path-to-libz>` — the build
reads the SONAME (libz.so.1) + verifies the wants against the
GNU table, the runtime binds DT_NEEDED from the container; the
fixture compresses a 300-byte pattern through `compress2` and
decompresses it back through `uncompress` (the uLongf*
out-params a byte buffer reinterpreted as ptr[u64], the read
through intrinsics.core.load), byte-compared, rc=0 on BOTH ELF
roads under docker. FLIGHT FINDS: the first arity (compress2
takes FIVE args — level; a garbage x4 answered Z_STREAM_ERROR
rc=1, the fixture's own catch), and the mac row's boundary
(zlib is NOT in libSystem's public surface on modern macOS —
REGISTERED as the mac system-dylib dep row, its own later
cut). Witnesses: the smoke's n150 legs (libz extracted from
each road's container at smoke time), the battery's synthetic
  GNU-hash fixture (the hit, the named miss, the SONAME, the
  consumer image's DT_NEEDED string — hermetic, no docker at
  test time), battery_elf_dyn whole green.

THE SIZE LAW'S SECOND REPAYMENT (the same session): the cut's
own additions pushed elf.rho (2053) and driver/native_dl.rho
(2026) OVER the 2000-line hard cap — the .so DEPENDENCY READER
family (the so_* walk, D2f cut 1's GNU lookup, the
elf_needed_sos resolution) moved VERBATIM to
`backends/native/elf_dep.rho` (250 lines) along the reader/
writer seam (the family reads OTHER .so's; elf.rho keeps the
writer's own image machinery), the facade's re-exports carry
the public surface unchanged (so_sonames_of, elf_needed_sos
now pub through backends.native). elf.rho 1838, native_dl.rho
1999; the whole tree under the cap again (swept); battery_
elf_dyn 16/16 green through the move.

D2d's MAC VARIADIC ROW LANDED (the session's fourth arc): the
last named refusal of the C lane retired. THE EMPIRICAL LAW
(clang -S, both sides): the callee reads EVERY va arg from the
CALLER's stack save area (no register saves in its prologue at
all) — named args ride the ordinary PCS windows, each extra an
8-byte [sp] slot, ONE CONTIGUOUS band with any register-
overflow named args. THE SEATING IS THE EXISTING MACHINERY:
the call window's wslot band already builds exactly that shape
for overflow args — `ffi_va_named_of` counts the named runes
and the walk routes every extra to the band (floats through
the band's wfp channel); the precheck's named refusal retired.
METHOD NOTES from the row's flight: (1) a child killed
mid-write can leave a CORRUPT ckcache record whose later read
fails as "source is not valid UTF-8" — purge build/ck when a
test child dies strangely; (2) the byte pins read the LITTLE-
ENDIAN word in the stream (str x11,[sp] = EB 03 00 F9, not F9
00 03 EB); (3) the battery row pins through the DIRECT isel
(isel_one_mac_arm64, hand-built IR, a stub label seated at
offset 0 — the caller-side band alone, the stub band is the
writer's own layer). Witnesses: the mac host E2E (native148,
printf's mixed tails byte-identical to the ELF roads, rc=0),
battery_macho's direct-isel row (sub sp,#16 + str x11,[sp]),
the smoke's mac leg flipped from the refusal grep to the full
expected output.

D2e CUT 1 — LINK METADATA (the fifth arc): the `<stem>.pc`
twin rides beside every generated header (dylib_header_beside's
own call — the soname, the byte-sorted exports, the toolchain
version; the empty-install-name road keeps the whole name —
the mac default artifacts). The battery pins the generator
pure (both stem laws); the smoke's dlnx legs assert the file
beside the docker artifacts. rho-pkg's manifest consumption
registers under cut 3's locking arc.

THE SMOKE'S OWN CATCHES (the seventh arc, the full dylib smoke
re-flight after the cut-2 edits): (1) LD's SECOND stricter law
— the exports TRIE must sit 8-ALIGNED in the linkedit
("mis-aligned LINKEDIT content 'exports trie'"; the install
name's length shifts the strtab and with it the whole chain —
the seats now pad to 8, the gap bytes zero); (2) a regression
the smoke caught the minute it flew — the beside-seat refactor
DROPPED the .h write (the .pc/.rs landed, the header did not);
restored, and (3) the mac120 inspection's asserts had
hardcoded the CANONICAL-path geometry (exactly 3 pad bytes) —
the law is the guard's own (band 4-aligned, zero pads, <4);
relaxed to it. battery_macho_dylib's chain pin moved to the
alignment law with the seats (trie after bind, pad < 8,
8-aligned).

D2e CUT 2 — THE RUST BINDING TWIN (the sixth arc): the
<stem>.rs module rides beside the .h/.pc (one beside-seat
call): the #[link] extern "C" block, the link name from the
.pc's own name row, the IR's Rust type map (params ride `_`).
FLIGHT FIND: the interpreter's stack depth — the first cut of
the generator nested the prototype walk inline and the deep
block nesting overflowed the wasm stack at run; the shallow
pair (the per-export prototype its own fn) fixed it — a law
worth remembering for the generators to come. The consumer
proof rides the dylib smoke's leg 4b (include!'d, compiled,
run: "generated binding ok"); the battery pins the generator
pure.

D2f CUT 2 — THE RUST CONSUMER (the same session's third arc):
the vertical proof's fourth row — the same dylib the C
consumer dlopens, LINKED through Rust's ordinary C path
(#[link] extern "C" + rustc -L/-l). THE ROW'S FIND: LD is
STRICTER than dyld — the artifact's LC_FUNCTION_STARTS blob
sat outside the __LINKEDIT segment (the module's le_off, before
the dylib road's data page moved the segment start) and dyld's
dlopen accepted what LD refused ("LINKEDIT overlap of start of
LINKEDIT and function starts"). The seat now rides at
symoff - 8 on EVERY road — the exec roads' bytes unchanged
(battery_macho's 31 byte-pin rows green), the containment law
pinned in battery_macho_dylib's own row. Witnesses: the smoke's
leg 4b (rustc compiles tests/ir/native117_consumer.rs against
the artifact, "rust consumer ok" rc=0), battery_macho_dylib
whole.

### Session 178 (2026-11-21): D2d CUT 3 — THE CALLBACK SEAT (fn_sym, the callee-saved base law, qsort into rho on all three roads)

Docs-first registered and LANDED whole in one session. THE
SEAT: `intrinsics.native.fn_sym(f)` (the `data_ptr` twin) — ONE
argument, a bare fn path to a plain top-level fn whose params
and result are all C-lane scalars; the result `ptr[u8]` is the
fn's OWN CODE ADDRESS, crossed to C as any pointer. THE
CALLEE-SAVED BASE LAW (why the exec roads need no thunk): arm64
pins the runtime window base in x27 at startup and x19-x28 are
callee-saved by the PCS — the C chain (qsort into the
comparator) preserves the rho caller's x27 whole; amd64 keeps
no base register. THE FLIGHT'S FIND (the crash that shaped the
design): the first cut lowered fn_sym onto the FN-VALUE seat
(`FnRef`) — and the native tramp pass rewrites EVERY FnRef onto
a `k.fnt$` trampoline whose param 0 is the capture box
(CallFn's own ABI) — qsort's comparator received the box-shifted
args and died reading [x1]=4. THE CURE: a distinct IR op,
`SymAddr(string)` — the tramp pass never touches it, both isels
emit the plain entry (amd64 the rip-relative lea 4C 8D 15;
arm64 the walker fill's own ADRP+ADD far pair on mac, ADR on
linux), and the op is its own LIVE EDGE in every reach walk
(the dl driver's BFS, par_main's edge walk, inc_edges_of — THE
PRUNING LAW: the fn is never CALLED from rho, the mint alone
keeps it on the module's fn surface). The wasm road refuses the
whole native table (the §19.2 law, boot's twin refusal name in
the closed set); the DYLIB-ARTIFACT road refuses by name at the
lower (the new `Ck.dl_build` flag, set beside the road flag — a
dylib's C caller crosses through the export thunks, its own
later row); the arg and signature refusals seat at check (a
non-fn argument; a fn whose params/result do not cross as C
scalars). Witnesses: the mac road E2E (codesign'd exec, rc=0 —
qsort sorted [42,7,99,1,20] through the rho comparator), BOTH
ELF roads under docker alpine (rc=0 each, rho-self builds), the
battery's two rows (the ldrsw pair pins THE PRUNING LAW — the
comparator rides the image; the lea byte pin; determinism
byte-equal; the three refusals by name), the smoke's dlnx leg
grows the n149 rows. Boot's side: the wasm-road refusal name
(`fn_sym` joins the closed native set); the grammar stays
closed (the intrinsic window is the seat).

### Session 177 (2026-11-21): THE SIZE LAW'S REPAYMENT — check_call.c at the cap, the intrinsics TU split (a pure move)

The cut-5 review's close found `boot/src/check_call.c` at
EXACTLY the file-size law's 2000-line cap — zero headroom, one
row from red. THE SPLIT: the intrinsics table's checker seats
(W.R11, §19.1/§19.2 — the parse-shape decoder `ck_intr_parts`,
the id table, the arity/typing walk `ck_intrinsic`, ~360 lines)
moved VERBATIM to `boot/src/check_intr.c`; the two entry points
dropped `static` and ride `check_i.h` (the check*.c family's
own internals header, the check_reprc.c precedent's seat);
`ck_call`'s dispatch (`if (ck_is_intrinsic_call(e))`) is the
unchanged seam. check_call.c 2000 → 1639; the moved bytes
extracted by line-range and re-attached untouched (the two
de-static'ed signatures the only edits). Witnesses: boot
selftest 2473/0 at the full count (the suite's dir-mode rows
skip under concurrent battery load — a count-varying face of
the lock law registered below), and the standing battery set
re-green through the split's commit parent. METHOD NOTE (the
selftest count's own law): `rho --selftest`'s tests/-tree
suite counts vary with concurrent `rho test` load — 2347 seen
while batteries ran, 2473 idle, twice-stable — the skipped
suite reports as absent, never as passed; a candidate row for
the runner's own sweep (make the skip VISIBLE).

THE SAME FAMILY'S SECOND SWEEP (the registered edge, closed in
the same session): a test name carrying specials broke THREE
more raw seats beyond the runner's collector. THE AUDIT: the
PARSERS were already correct (both take the T_STRING token's
decoded value; boot now also keeps the triple form on the node
— TestNode.triple, self's n.triple twin — so fmt's replay law
holds); the AST DUMPS were already escaped (o_string_lit /
ast_escape); the TYPES DUMPS printed the name raw (boot
types_decl's ND_TEST, self dump_types_decl_ck — both now ride
the escaped literal); and FMT's test-decl print was a
boot/SELF DIVERGENCE — self's TestDecl arm already printed
f_string_lit (triple replay included) while boot printed the
raw bytes, so any name with a quote or control byte produced
output that did not re-parse (the fixture's first fmt flight
caught it live). Both printers now agree, probe-pinned
byte-identical over the fixture. Pins: tests/lang/
dump_esc_test.rho (a committed fixture whose name carries a
quote and a real 0x1f byte — it rides the runner's collection
AND the suites' dir walk), dumptest's types_escape_test_name
(the \x1F-uppercase dump law), battery_front's types-dump row
(the self twin). Witnesses: boot selftest 2475/0, battery_front
59/59.
