# Status log — 2026-11-12 … the four-defects day and D1's momentum (live)

**LIVE** — session 151 and later land here in ARRIVAL ORDER (the
append convention sessions 101+ actually used). Sessions 140–150
moved verbatim to
[2026-11-10-s140-144-register-open.md](2026-11-10-s140-144-register-open.md)
and
[2026-11-11-s147-150-waves-land.md](2026-11-11-s147-150-waves-land.md)
at the 2026-11-12 cuts (the ~1,000-line protocol boundary, D1's
law — the first cut rode the boundary's overdue line; the
second, the same day, split the archive at the 11-10/11-11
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

### Session 158 (2026-11-13): E2'S FIRST TWO CUTS — the sync design RFC, and the futex seat on Atomic landed whole both roads

CUT 1 — THE DESIGN (docs/design/sync.md): the std surface E2
names, docs-first. The SCOPED-CLOSURE law is the core (Mutex.with
and RwLock.read/write take fn(mut T) -> R — no manual lock/unlock
pairs, a leaked pair being a silent deadlock class a borrowless
language cannot police); Channel[T] is bounded-only MPMC with the
total closed law (send false / recv None after close); and the
ONE language seat the wrappers need is the futex on Atomic.
CUT 2 — THE FUTEX SEAT LANDED: §27-2 grew a.wait(expect) -> bool
and a.notify_all() on the LOCK-WORD CLASS (u32/i32 alone — a
wait compares the whole 4-byte cell; wider lanes refuse by name,
futex_lane_refusal_test both roads). Boot: the check arm + the
0xFE misc emission — THE SUBOPCODE PAIR WAS THE FIRST FLIGHT'S
CATCH: wait32/notify are 0xFE 0x01/0x00 (the misc family the
join protocol's own tails use), NOT 0x46/0x47 (the rmw xchg
family — the external validator's decode caught what the first
emission guessed wrong). Self: the checker arm (ids 59/60), the
lower's futex arms (wait's i64 timeout rides its own lane), and
the irgen operand special-case. TWO ID-SPACE COLLISIONS healed
in flight, the seat's own lesson: boot's emit dispatch once
routed op>=7 to Shared so wait silently degraded to a plain load
(wasm-validate's stack check caught it), and the self checker's
first ids 56/57 collided with intrinsics.native.isa/os (the
native gate now reads exactly 56-58). REFINED BY ITS OWN PROBES — THE SEAT'S WAKE WORKS: the
first flights' "wake lost" was the JOIN's own race, not the
futex: a main parked in wait32 when the child ran races into
join's wait64, and in that narrow window THIS ENGINE's child
dies after its notify and before the done-bit OR (the child
completes with one more tail instruction — a printf; the
no-printf shape spun forever on a bit that never came; the
no-join shape wakes and exits clean). TWO HARDENINGS LANDED:
the join's wait64 now carries a BOUNDED 50ms timeout (the loop
re-tests — join liveness never again depends on the engine's
wake fidelity), and the fixture pins the proven shape with the
child-tail print marked load-bearing. REGISTERED OPEN: the
child-death window itself (engine-level; an engine probe or a
wasmtime upgrade closes it; the std.sync wrappers use the seat
now, keeping the bounded-spin shape). WITNESSES: futex_seat_test green through build + validate
+ wasmtime; the lane refusal identical both roads; selftest
2342/0; diag 311, lang 183, std 46; the wasmtime legs 45/45 +
threads 3/3 + spawn 8/8 (the seat row joined the spawn set).
THE SECOND WIND — STD.SYNC CUT 1 + THE JOIN POLARITY FIX:
std/sync/lib.rho lands (Mutex/RwLock/Channel, spin-cas, the
scoped-closure law; the named-fn mut convention proven by
probe). THE HEADLINE: THREAD_JOIN NEVER WAITED — the loop's
branch exited when the done bit was CLEAR (i64.eqz + br_if),
join returning immediately for unfinished children; every
earlier spawn fixture passed by RACING (children usually beat
the parent's prints; parked-main shapes masked it whole).
Root-caused by a slow-child probe (join returned flag=0 in
9ms); the fix branches on the bit itself. The "child-death
window" retired — children never died. TWO EMIT GAPS
found; the FIRST HEALED THE SAME NIGHT — the fnref pre-scan's
miss was never about helpers: a no-return fn body's block TAIL
is statement-shaped and scan_expr's silent default dropped it
whole (every fn ref and closure under that tail uncollected);
the default now routes statement kinds through the statement
walker (an explicit kind list — the two defaults route to each
other, the list is the loop breaker). The second (the
nested-closure mint's "indirect call type mismatch") stands.
REGISTERED BEHIND THE CONTENTION ROW: the UNALIGNED-ATOMIC
TRAP — any atomic through the spawn capture chain (worker
closure -> helper -> m.with) traps "unaligned atomic"
(minimized to spawn+helper+one guarded fetch_add; the
non-spawned twin green; root cause open). Witnesses:
sync_mutex_test green BOTH roads at the sequential-double-
helper shape (300 guarded atomic increments); threads leg 4/4;
README's package list carries sync.

### Session 157 (2026-11-13): D1 CLOSED + THE VALUE-MODEL EVIDENCE ARC — and the self checker's same-named-targ defect the map-key probe caught

THREE ARCS. (1) D1's checkbox closed with a fresh two-road
re-verification (all six dyn fixtures green through boot AND rho-self
under RHO_FUEL; dyn It[Item = i32] runs both roads; a named argument
outside the dyn bracket refuses by §9.1) — every seat the flight
records name was already landed; only the checkbox itself was open.
(2) THE W.0.4.0h EVIDENCE ARC CUT 1: five vm_* fixtures pin the
RFC's rows 1/2/3/4/5/9 — the copy/alias matrix (scalars copy;
structs/arrays/strings are handles; enum rebinds leave the source;
closures capture handles shared, scalars copied), the substring
mint (owning copy, returned mints survive their source), THE MAP
KEY HOLE (row 4, pinned as current behavior: a struct key mutated
after insertion strands the entry unreachable BOTH ways — and
Map.keys() hands back the stored key handles, the same hole
through the API), and the allocation counts (a live slice mint
costs 48 B; a live struct "copy" costs zero — the +1 retain
alone). (3) THE FIND the map-key fixture surfaced and the same
commit healed: ANY Map at a user struct key whose name equals the
gparam (struct K under Map[K, V]) failed to LOWER on the self
road — "the method instance of 'Map.rehash' was not registered".
Root cause (instrumented through four seams): fn_check_g's owner-
gparam graft ran during INSTANCE RE-CHECKS too, gparamize re-
minted the substituted concrete targ App("K") into a free
Var("K") — the receiver's owner args unbound, the nested
registration suppressed by the template guard; the lower then
missed the registry entry (it registered only later, from the
lower's own re-consult — the instrument showed the ordering).
String targs ride Ty.Str (never gparamized), renamed targs miss
the gnames table — ONLY the same-named bare App fell through:
rung 3's residual shape, exactly the name-keyed aliasing family.
THE FIX is one guard: the graft runs at the abstract check alone
(an A8 tvar clone seats its own gparams through f.gparams).
WITNESSES: the fixture green both roads; boot lang 183/diag 310/
std 46/strops 5/modsys 20; the re-host floor 42/43 through self;
typarity 225/225 byte-identical (the five new fixtures ride the
sweep); battery_ckcache 18/18; fmt fixpoint everywhere touched.
CLARIFIED IN FLIGHT (no action): the floor's one red — dyn_assign
under a standalone `rho-self test` — is the fuel law's own shape:
the outer interpreted self-compile exceeds the default 2^32, the
gate arms RHO_FUEL=2^36 for every interpreted leg (session 60's
law), and a bare run starving is the lever's meaning, not a
defect (verified by stash A/B: byte-identical pre/post fix).
REGISTERED (minimized + kernel-audited the same flight): the two
bump-probe vm fixtures pin BOOT's numbers; the self road measures
+128 B on the same programs. THE MINIMAL REPRO is per-CALL, not
per-callsite: N printf calls grow the self road's high-water by
(N+1)×128 (loop-100: +12928), while boot holds +128 flat after
the first call — the per-call block IS the fmt builder
(k.buf_alloc(0,64) = 80 B = the 128 class), it IS released per
call (the emitted main's `call 9`), and it is NEVER REUSED by
the next call's buf_alloc on the self road. KERNEL AUDIT: k.buf_
alloc, k.sb_cat, and k.sprint_i64 are byte-identical between the
roads' modules (modulo fn indices); k.release's only text
difference is the nwalkers-gated walker prune (inert for
walker-free programs, and the leak persists with walkers
present); the literals ride the pool on both roads. The
suspicion moves to the ALLOCATOR STATE LAYOUT: the self module's
heads table / heap-base placement (K_OFF_HEADS) or the
interpreter's accounting of it — the free-list push finds a
different class head than the pop consults, or the freed block's
size word reads differently at release time. NEXT FLIGHT: diff
the two modules' kernel data layout (heads offset, heap base,
size words at p+12) on the same program; a one-probe instrument
over buf_alloc's pop path answers it.
RESOLVED (2026-11-14): the registered flight's instrument
answered it — the LAYOUT WAS IDENTICAL (both roads' data segment
0 byte-equal: bump/end/pooltop words, the 35-entry class ladder,
the heads region; only the vt-record count and pool placement
differ, allocator-inert). The divergence sat in the CALLEE, not
the state: boot's printf tail releases the builder with
k.srelease (the DATA pointer's −24 shift to the header), while
the self road's low_fmt_call emitted IrOp.Release on the
builder's I32-typed chain register — irgen's type dispatch
routed that to the plain k.release, the header-pointer contract
applied to a DATA pointer. The first four CONTENT bytes burned
as a fake "rc": never 0 for text (no free — the +128 B/call;
the repro's law is N×128 exactly, loop-100 = 12800), and a
builder whose first content word IS a small integer fires the
death tail on a FAKE header and pushes a pointer INTO the live
block onto the free list (the corruption class, constructible
as eprintf("\x01\0\0\0") — word exactly 1). THE FIX is one
line: the printf tail calls k.srelease explicitly (lowfmte's
own Buf2 comment-law), matching lowfmt's builder tails. THE
RE-PIN: the leak had been absorbed into 22 floor-battery bump
pins — all re-measured, every delta exactly N×128 of the
program's printf count (weak_none 66352→65712 = 5×128;
text_test 87072→80160 = 54×128; tuple_agg_release
73952→72928 = 8×128). WITNESSES: printf_bump_flat_test green
BOTH roads (probe: heap — 100 empty formats + the two word-1
eprintfs + the closing line hold the bump at ONE block, 65664
on both roads; RED under the fix's stash A/B on the self road);
the floor battery's rows whole (W.weak 8/8, discard 2/2, the
S1.3 family, std.text, D1 dyn — each group re-run green);
boot suites 649/649; fmt fixpoint on every touched file.
OPEN under W.0.4.0h: the decisions themselves; rows 7 (C
ownership — rides D2) and 10 (the migration audit).

### Session 156 (2026-11-13): THE PORTMAP HEAL — session 155's docs committed, and the drift that stopped gate leg 9 closed

Session 155's docs-only arc landed uncommitted (four new documents —
product-charter, evolution, design/interoperability, design/value-model —
plus the README/TODO/spec/production-plan/phase-file pointers). This
session committed it whole after review (all cross-links resolve; the
release-blocking rows coherent across files). THE OPEN DEFECT CLOSED:
the drift itself had THREE layers, not one. Layer 1 — session 154's
cap_header_malformed_refuses/cap_header_means_its_number testrun rows
(mechanical regeneration; testrun is not landed, empty counterparts are
legal scaffolding). Layer 2 — lex/attr_opener (9b17f77, repr(C) slice
3a) sat UNMARKED in a LANDED suite: the self road had the scanner arm
but NO lex-level pin, so the heal added the white-box block
"the attribute opener is one two-byte token (W.0.4.0 31)" to
battery_front.rho — #[ scans as one Attr token with span.len 2, and
a bare # keeps the stray-character refusal. Layer 3 — check/
repr_c_layout_pins, same commit, counterpart EXISTED but was never
marked: the battery's repr(C) block pins the same declaration with
the same offsets (P [0,8,16,18] 24/8, Q [0,4] 8/4) — marked to it.
WITNESSES: portmap --check clean (gate leg 9 green standalone); the
new battery block green under its filter; the repr(C) battery block
green; fmt fixpoint holds on the touched battery file. The empty-row
law's find: regeneration alone would have left two MISSING rows in
landed suites — the drift was never just the missing regeneration.
OPEN: the value/view decisions themselves and D2a–D2f implementation
(carried from session 155 unchanged).

### Session 155 (2026-11-13): THE COMPATIBILITY CLOSE — product direction, docs-first integration, and the release blockers

USER DIRECTIVE: future completion must not redefine valid programs;
the design has to join the existing tree DOCS-FIRST, with native C ABI
treated as real platform infrastructure rather than an optional tail.
THE LANDING: docs/product-charter.md records why a user chooses rho and
what "small but complete" includes; docs/evolution.md makes 0.4.0 the
final planned source-breaking window, classifies the source/behavior/
API/ABI/CLI/package surfaces, and defines the proposal → RFC → roadmap →
spec → implementation → release path. spec §10, README, TODO, and the
production plan all point to the same contract. THE RELEASE RULE CHANGED:
only a deferrable row can move whole to 0.5; a release-blocking row waits
or narrows the public mission. W.ffi-native / D2 is release-blocking and
now includes imports AND exports, linking, callbacks, ownership, runtime,
bindings, and real C/Rust-or-Go consumers, sliced D2a–D2f in the new
interoperability RFC. W.0.4.0h is the other blocker: the open value-model
RFC registers the decisions that cannot be made compatibly after 0.4.0
(struct/slice/string/mut/Hash-key/error/panic/extern/resolution). It is
NOT law and authorizes no COW or lifetime redesign; every accepted change
must grow implementation + conformance + migration rows before G6.
Docs-only session: no compiler, runtime, grammar, or test behavior moved.
WITNESSES: changed-doc links + sizes + heading uniqueness, diff-check,
gate shell parse, and the conformance map green. The full gate passed
through leg 8, then stopped at leg 9 on PRE-EXISTING portmap drift:
session 154's cap_header_malformed_refuses and cap_header_means_its_number
rows were never regenerated into tests/self/portmap.md. The docs-only
arc deliberately does not rewrite that generated test map.
OPEN: the value/view decisions themselves and D2a–D2f implementation.

### Session 154 (2026-11-13): THE CLASSING FIX'S SELF-SIDE REPIN — and the wall-cap pin that seated std.text's battery twin

Opened on session 153's uncommitted aftermath (the working tree
carried the self canary re-pin, the battery's eight re-pinned
bumps, and the floor's three departing weak rows) and the review
found the close-out HALF-DONE: tests/std/text_test.rho left the
re-host floor with a comment claiming its stdout rows "keep their
self-side coverage through typarity's sweep" — FALSE by typarity's
own law (the sweep excludes tests/std/*, std-using fixtures twice
over). MEASURED: text_test through rho-self runs 79.8s wall,
stdout byte-identical to boot, and fails ONLY on the bump line
(self 87072 vs the fixture's boot 80352) — the classing fix
split the split-builder loops' recycling cross-road, and the row
needed a seat, not a farewell note. THE OBSTACLE was real: the
battery row died at the harness's per-case 45s wall cap
(CASE_CAP_S, session 52's law) — the true meaning of the original
comment's "over the battery's own time cap". THE CAP PIN (§12's
newest header, spec-first): `// cap: <seconds>` declares the
file's own per-case wall clock — plain digits 1..86400, the B2
visible-refusal shape, file case and block file alike through the
budget pre-scan (the fuel-only pre-scan widened to two headers,
its "exactly one header" law amended in the same breath);
deliberately NO environment knob (a wall cap is a promise about
the slowest honest case, not an operator's ambient — RHO_FUEL
exists because fuel is deterministic). Pinned by two selftest
rows (the malformed trio — file case, block pre-scan, the 90000
day-bound refusal; and the means-its-number pair — `// cap: 1`
under 2^36 fuel kills a spin on the WALL verdict, a generous cap
stays green). THE SEAT:
battery_selfrun_floor declares `// cap: 200` and carries
std.text's self twin whole — the 38-row stdout family + the
87072 bump, the weak_accessor precedent's own shape. THE REST OF
THE REPIN verified as found: the self canary rebuilt
byte-identical (25890 bytes, digest a90f6a13…), the battery
42/42 + the new twin, the floor's remaining 40 rows green
through rho-self with the run row identical, fmt fixpoint on
every touched file, selftest 2342/0. OPEN under D1: unchanged —
the self road's emit cut, the T1 re-pin. NEXT (this session):
the self emit cut's port map — self's trampoline law already
skips the box for top-level fns, so the dispatch rides the
EXISTING fn-value machinery (VT stores = FnRef pairs, CallFn
with [obj, args], box 0) with zero ABI change; the walker is a
registry entry stamped via WalkStampReg; the two refusal seats
to retire live at lowstmt's let seam and the assignment store.

THE SECOND HALF — D1's SELF-ROAD EMIT CUT LANDS (the row's last
open seat beside the aggregate lane): the self compiler now OWNS
the whole dyn pipeline, speaking IR at the lower
(libs/compiler/ir/lowdyn.rho — the F4a lesson's structural
seat, no check-side desugar). THE PORT MAP paid off exactly as
surveyed: self's trampoline law already skips the box for
top-level fns, so the dispatch rides the EXISTING fn-value
machinery with ZERO ABI change — the VT block stores (FnRef
slot, 0) pairs by the fn-value store law, and CallFn passes
[obj, args] over the impl's trampoline. THE SEATS: is_rc counts
Ty.Dyn (the death law's foundation — a binding read owns the
pair +1, every release dispatches the header's walker record);
the SHARED dyn-pair walker joins ls.walkers as an ordinary lazy
layout (acts WRel(16)/WRel(20); the WDelta's empty decl_name
rides the parallel replay's dummy arm, the WalkStampId remap
covers it by construction); the MATERIALIZATION at the
annotated let; the DISPATCH at the method call (the borrowed
(slot, 0) pair, the obj k.retain'd, the receiver's +1 released
after); the ASSIGNMENT COERCION at the plain store — THE SEAM
CLOSED: the check already accepted the shape (session 153) and
binding the raw struct was a SILENT MISCOMPILE (the first probe
trapped "undefined table element" reading struct fields as pair
fields); the dyn→dyn rebind rides the ordinary read's retain.
The native roads keep their named refusal (the E wave's seat).
THE T1 RE-PIN (§32.5) landed with it: the fixture grows exactly
ONE dyn dispatch and both rows (boot's selftest mirror + the
battery's wat walk) hold the COUNT law — exactly one non-kernel
call_indirect, never zero, never more. WITNESSES: dyn_dispatch
and dyn_assign GREEN through rho-self AND wasmtime byte-agreed
(wasm-validate clean on the self-built module); dyn_pair_death
green with the battery's own bump pin (in-process 65936, the
selfcli road's startup residue 65808 — each seat pins its own
measured number); the dispatch/assignment rows joined the
re-host floor. OPEN under D1 (the row's own tail): the
AGGREGATE lane (dyn_tuple_test keeps its named refusal) and the
CONTAINER cut on self (Vec[dyn Draw]: the check's overload-lane
dyn consult + the push-lane materialize + the dyn slice cell —
boot's container cut is the porting map).

THE THIRD ARC — THE CONTAINER + AGGREGATE LANES (the row's tail
closed, same session): the check's OVERLOAD-LANE DYN CONSULT at
both pickers (the free lane and the method lane — boot's
pick_overload twin: visibility via has_visible_impl, the
candidate fits without unify); the ARG-LANE MATERIALIZATION at
all three call seats (lowdyn's dyn_arg_at); the dyn slice cell
(elem_width 4; stamp_slice_walker's is_rc admits it by
construction — no new registration law); the AGGREGATE lane (a
dyn tuple/array cell = one 4-byte ERelRef lane in
agg_step_push + elem_lane_row). TWO LAW DIVERGENCES the port
caught, both healed at boot's own law: the DECLARATION-seat
refusal narrows to the BARE dyn (a Vec[dyn] param is the
container's own shape), and the INSTANTIATION re-check validates
BODY-grade at its params (boot's ck_fn_body — the Ck grows
inst_recheck, so push[dyn Draw]'s clone never re-walks the
declaration seats). THE GET-PATH LEAK (the arc's own find,
rooted by bisected probes): the death container leaked 141
B/round through self — one-push clean, 8-push clean, two-impls
clean, +get LEAKS — is_managed_field_ty missed Ty.Dyn, so
Option[dyn Draw]'s row never walked its payload (the pair + VT +
obj stranded in the row at every get); the dyn payload is now an
ordinary managed rc lane and the erel plan's ref step lands
automatically. WITNESSES: all five dyn fixtures green through
rho-self; dyn_container + dyn_tuple byte-agreed on wasmtime
(validate clean); the death container recycles at the 67024
floor CROSS-ROAD (the fixture's own pin — no battery twin
needed); the five rows joined the re-host floor.



### Session 153 (2026-11-12): THE SPAN SEATS, THE DOCS REPAYMENT, THE FnSym VERIFICATION — and the day's second half: THE KERNEL CLASSING FIX + D1's HETEROGENEOUS CONTAINER

Opened on the working tree's uncommitted arc (the seats + the
bench flip + Map.put's local vals handle) and the review closed
three gaps before the landing. THE SEATS: `text.split_at(s, at,
to, sep)` and `text.parse_i64_at(s, at, to)` run F1's own walks
over s[at..to] with ABSOLUTE offsets — rho's `s[a..b]` OWNS a
fresh copy (no borrowed view exists), and a 200k-line CSV walk
paid 600k such copies (row + field) for nothing; the seats are
the zero-copy equivalent of the twin rust's &str slices. The
whole-string twins (split, parse_i64) now delegate to the span
seats — one walk, both doors. THE BENCH FLIP: bench/rho/
textparse.rho rides the seats (same task, same sum 20099800000,
no materialization); interpreted run clean under the gate's
fuel. THE REVIEW'S THREE FINDS: (1) the recorded heap pin was
stale twice over (92200 written against a mid-flight tree; the
landed tree measures 92208 — the pin is re-measured, not
inherited); (2) NO BOUNDS LAW — split_byte_at read s[i] directly
(to past the end trapped mid-walk) and `to - start` wrapped a
usize when at > to; THE SPAN-BOUNDS LAW now refuses at the seat
what the slicing twin refuses at the slice (`panic: the span is
out of bounds`, both arms pinned by their own fixtures —
text_span_panic_test / text_span_panic2_test); (3) the edge rows
— at == to names ONE empty piece (both seat widths), the empty
span parses to None, and an interior separator run yields its
empty middle piece at absolute source offsets. Map.put's insert
path now writes through its local vals handle at BOTH seats
(the key-update arm still touched self.vals — the rehash/get
pattern, completed). Witness state: suites 634/634 (the two
span-panic rows their own files); fmt fixpoint holds on every
touched file; the four text rows + collections family green
standalone.

THE DOCS SOFT-CAP REPAYMENT (the same session's second arc): the
gate's leg-14 size guard was RED at HEAD — two files over the
1,400-line soft cap with no cut riding (the s140–150 archive at
1,609, the 0.4.0 phase file at 1,496+9). Both cut along their
real seams, every move proven verbatim by byte-reconstruction
against HEAD: the archive split at the 11-10/11-11 session
boundary (s140–144 / s147–150, 679 + 945), and the phase file's
three biggest landed records (A8, F3, G1's tail — 364 lines)
moved to the w040-landed-records archive under the D2 precedent,
each row keeping its definition and one pointer. Leg 14 green
again; the phase file stands at 1,158.

THE REGISTERED FnSym BLOCKER, VERIFIED CLOSED (the session's third
arc): session 152's registered defect ("the SELF CHECKER refuses
the compiler tree — 'unknown type FnSym'; BLOCKS THE RING; the
root-cause is the NEXT session's first probe") does NOT reproduce
at HEAD. The minimal repro — a target whose only line is
`use check.FnSym;` under driver.dump_types — answers the full
type dump, exit 0, fuel 2^36, ~2 min interpreted. The fix is
already in the tree: 36077d3's ty_validate_pub (the body-seat
annotation walk — Vec[FnSym]'s elem rides the package's own
visibility, so the DECLARATION-grade arg walk refused; the pub
twin defers the elem's resolution to the layout, boot's
check_annotation_pub law). The transitive shapes (`use ir;`,
`use ckcache;`) exceed any interpreted budget this side of the
ring's own flight — the ring re-flight remains their acceptance
— and `use ir.lowcall;` from outside ir/ refuses as
package-private, correctly (the privacy law holding is itself a
witness). THE STANDING WITNESS the log said was missing ("nothing
in the gate exercises the shape"): tests/modsys/typx_deep_test —
a facade pub-use re-export of a TYPE, deep-imported by the
consumer, used at body-seat annotations (the let arg walk's own
class), std-free so typarity's sweep carries it through the SELF
checker byte-for-byte; green through boot's suite row and the
self checker's dump, both roads this session.

THE KERNEL CLASSING FIX (the session's fourth arc, found THROUGH
the container work): every same-shape slice loop bumped the heap
forever — `make([]i32, 4, n)` in a 1000-round loop grew the bump
64 bytes a round, at HEAD, with no dyn anywhere. THE ROOT:
buf_alloc OVERWROTE the header's classing word (size@12) with
`24 + cap` — sixteen under the bump path's own store (need −
ptr, the TOTAL block bytes) that every death reads back as
class_of(size−16). Each freed slice block classed one rung LOWER
than its allocation was classed at: pushed to a free list the
same shape never allocates from, so the next round bumped fresh,
forever — and the overwrite also broke the reuse law's own
promise ("the header keeps its size for the next death": a
reused block's word shrank to the new tenant's request). THE
FIX deletes the overwrite in BOTH wasm kernel twins (boot
kernel.c + the self road's kernel_buf.rho); the native runtimes
never wrote the word — unaffected by construction. MEASURED:
the []i32 loop 129664 → 67024 flat; the release-audit family's
21 standing floors re-pinned, every one DOWN (text_test's split
builder 92208 → 80352); the canary re-pinned (deliberate
emission change, deterministic double-build), INC_VTAG re-keyed
(1202876999055414160, 193 files); testrun grows RHO_BUMP_DBG (an
env-gated stderr floor print, RHO_RC_COUNT's own precedent —
the re-pin knob the batch repin rode).

D1's HETEROGENEOUS CONTAINER (the registered open seat, LANDED
on the boot road): Vec[dyn Draw] rides the vtable pair as an
ORDINARY REFERENCE CELL. THE LAW: ty_is_rc counts TY_DYN — a
dyn binding read owns +1 (the rebind's explicit-retain arm
RETIREs into the ordinary let path), container loads/stores/
walkers keep the per-cell discipline, k.release dispatches the
pair walker through the header's vt record. THE SEATS: the push
lane materializes the pair at the CALL (emit_arg_for_param — a
dyn-typed instantiated param meeting a concrete argument, the
let-site coercion's own shape; the check's overload-lane dyn
consult had landed with the third flight); emit_dyn_pair_
materialize decouples from the let (the value node rides a
parameter); the dispatch releases its receiver +1 after the
call; the deep-dyn emit refusal RETIREs; elem_width counts the
dyn cell 4 (the elem_size fallthrough's 8 made a two-element
container store its second pair past the cell — the trap the
fixture pair caught); ck_record_slice_elem + slice_walker_of
admit the dyn cell (the §27 cells' own registering class); the
rebind arm and scope_track_dyn retire. THE INLINE AGGREGATE
LANE rides the same law (a dyn in a tuple — agg_elem_managed
counts it; the emit-cut row's deep-tuple refusal retired with
it, the positive row dyn_tuple_test). FIXTURES: dyn_container_
test (two impls, six pushes past growth, the full walk, pop —
interp + wasmtime byte-agreed), dyn_container_death_
test (1000 rounds of an 8-pair container dying at fn return —
the bump stays at the 67024 floor, pairs and VT blocks and the
buffer all recycled), dyn_check_cut re-pointed at the bare-dyn
PARAMETER (the container seat it carried is legal now).
Witness state: suites 638/638, selftest 2332/0, fmt fixpoint on
every touched file, the canary deterministic.

THE ASSIGNMENT COERCION (the session's fifth arc — the cut's
own next slice, LANDED the same window): a dyn-typed slot
rebinds to a FRESH concrete value through the pair. THE CHECK
consults the dyn coercion at the assignment compare (boot's
check_stmt else-if arm; the self twin in exprty's path-assign
walk, dyn_coerce imported), registering the (trait, target) row
and proving the impl visible — a non-impl value keeps the
generic named refusal. THE EMIT materializes at the plain
store (the let seat's own law; the old pair's +1 dies through
the target store's ordinary rc overwrite — ty_is_rc counts the
kind). FIXTURE: dyn_assign_test — 1000 alternating rebinds
(Sq/Ci), interp + wasmtime byte-agreed, the heap probe pinning
the floor (65952 — every displaced pair, VT block, and object
recycled); the must-fail row the seat carried retired with the
seat. The self ROAD's check accepts and dumps byte-identically
(verified through driver.dump_types); its LOWER still refuses
the dyn-mentioning shape by name — the registered self emit
cut, now the row's only open seat beside the T1 re-pin. OPEN
under D1: the self road's emit cut, the T1 re-pin.

THE JSON RECORD REPRESENTATION (the session's sixth arc — G1's
registered next cut, "the remaining json cost is allocation-
structural, a Map per record"): Json.Obj rides a Vec of (key,
value) PAIRS, not a Map. The thesis held: a JSON object is
small — one Vec's growth against a Map's three cap-8 arrays
(keys/vals/state) per record, and a linear scan beats the hash
at three entries. MEASURED (20-run A/B, wasmtime, the pinned -O
stage): 1.11s → 1.05s (5.4%, the 20k-record round-trip bench).
THE LAW CHANGES: members encode in INSERTION order (the Map's
slot order was hash-scattered — the one pinned byte that moved,
re-pinned), and a duplicate key REPLACES at its own stand in
the decoder (Map.put's last-wins carried to the pairs). THE
API: Json.get(key) — the field seat, a linear scan (an enum
method with a mut receiver is illegal — Json is a value type;
builders push pairs directly, dup-free by construction). The
Map-cell test beside the Obj rows keeps its Map (a Map OF Json
is still a Map); the migration touched the bench, two test
files, and the lib — every Json.Obj consumer in the tree.

---

### Session 152 (2026-11-12): THE EMIT CUT'S THIRD FLIGHT LANDS WHOLE — THE DEATH LAW, THE REBIND, AND THE PARITY HEAL

The session opened on session 151's uncommitted third flight
(the working tree carried the materialize/dispatch with the
second flight's k.retain root fixed) and the review found what
the first two flights never reached: NO RELEASE PATH EXISTED.
`ty_is_rc` refuses the dyn kind, so `emit_value_release` fell
through every arm — every pair, VT block, and concrete object
LEAKED (the heap probe's RED: 1000 loop materializations bumped
209664, 144 B/iteration); and the materialize never retained the
PAIR itself — k.alloc is zero-fresh rc, so adding the release
arm without the expression's +1 would have wrapped the count
negative instead of dying. THE DEATH LAW (three edits, one law):
the TY_DYN release arm dispatches the header's vt record (the
pair walker releases both fields — the obj's own header
self-dispatches its struct walker), the materialize yields +1
like every managed literal, and the REBIND — a check-accept/
emit-refuse seam the review also found (`let e: dyn Draw = d`
passed boot's ty_eq short-circuit and died at an internal emit
text) — is implemented on the law a dyn EXPRESSION is always a
+0 borrow; the new binding's +1 rides an explicit retain.

THE PARITY HEAL the rebind forced: self's let law consulted the
coercion on EVERY dyn annotation (the rebind refused
§32.1-by-name on the self road at CHECK); boot's ty_eq
short-circuit is the law — a same-type dyn→dyn rebind is not a
coercion — and self now carries it (stmtty's consult fires only
on !same). THE PROBE WITNESS: tests/lang/dyn_pair_death_test
pins the first-iteration floor (65936: 2000 loop materializations
+ rebinds + a callee-scoped death, all recycled); the two stale
must-fail rows re-point at the seats that still refuse by name
(dyn_check_cut → the heterogeneous Vec[dyn Draw];
dynlaws/emit_cut → the deep tuple mention). The second flight's
two roots close with the fixture's own shape — the discarded
statement dispatch and the trigger triple both green; sretain's
no-op off the string pool was the whole family (dc53e64).

THE WALKER CONSOLIDATION (461195d): the N per-(trait, target)
walkers were N IDENTICAL fns (the body is pair-shape only; the
obj release self-dispatches) — ONE shared walker now, the Shared
cell's own law; the walker-id map retired for a plain has/id
pair on Em.

Witness state at the close: suites 632/632 (lang 174, diag 312);
selftest 2332/0; wasm-validate + wasmtime green over the new
binaries; tok 302/302, ast 307/307, typ 220/220; fmt fixpoint;
the canary byte-identical after both commits. OPEN under the
row: the container element walk, the assignment coercion seat,
the self road's own emit cut, the T1 re-pin.

**The vreg slot reuse** (the "lazy" survey's fifth item, measured
then landed): the self backend gave every vreg its own wasm
local; the census — a rho probe over lower_fn_all, riding the
use-walks the ir facade now exports — measured 72-78% of a
module's vregs as block-local temporaries. THE LAW: a block-local
vreg (single def, every use inside one block) shares a per-lane
pool local with every same-lane sibling whose within-block
interval it cannot overlap — SSA forbids a same-block use before
its def. TWO GUARDS the differential floor RED-proved before
they were named: rows (EnumAs/Buf2/Fn2 spans) never pool — their
slot reads are IMPLICIT at every operand site (the use-walk
matches the base register only; closures.rho's box lane read a
clobbered slot); and a block carrying an UNMODELED op never
pools — op_uses' `_` arm answers false for the v128 Simd family,
Drop, and MemGrow (v128_test read deterministic garbage). The
op_modeled walk and op_uses' match must grow together. MEASURED
(020_control): total locals 698→642, max/fn 124→74 — the win
lands in the big frames. Witnesses: diffself 60/60, batteries
irgen 8/8 + wasm 16/16 + wasm_v2 12/12, suites 632/632,
typarity 220/220, the self canary re-pinned (deterministic
rebuild, deliberate emission change), fmt fixpoint, INC_VTAG
re-keyed (192 files).

**REGISTERED DEFECT (found by the child-build re-flight, BLOCKS
THE RING): the SELF CHECKER refuses the compiler tree itself**
— "checkerror unknown type 'FnSym'". MINIMAL REPRO: a target
whose only line is `use check.FnSym;` fails under
driver.dump_types (the deep import of a TYPE the facade
re-exports); `use ir;` and `use ckcache;` alone fail the same
way (they transitively pull the two FnSym users). BOOT checks
the same tree green (the boot-built module runs); the failure is
the self checker's resolution of a package-facade TYPE re-export
consumed as a deep import — the last ring child flight predates
the break, and nothing in the gate exercises the shape (the
self canary is boot-built; typarity's sweep is std-free). The
root-cause is the NEXT session's first probe.
[HEALED — session 153, commit 36077d3 (the annotation-grade
walk now defers the elem's aggregate resolution to the layout,
boot's check_annotation_pub law); the standing witness is
tests/modsys/typx_deep_test.rho ("the ring-child find", std-free
so typarity carries it through the SELF checker byte-for-byte).
RE-VERIFIED 2026-11-14 (session 159's historical sweep): the
live repro `use check.FnSym;` resolves and builds through the
self road; the registration below stood un-annotated past its
own fix.]

---

### Session 151 (2026-11-12): THE ZERO LAW'S FOUR ROADS, THE BENCH TAIL, TWO EMISSION DEFECTS ROOTED SAME-DAY, THE PRELUDE'S MISSING REGISTRATION, AND D1'S CHECK CUT IN THREE SLICES

Opened with the standing uncommitted arc (the float zero law +
json's integral fast path) and closed fourteen commits later with
D1's check cut flying on both compilers. The day's own shape:
every perf row pulled a latent compiler defect up with it, and
every defect fell to a same-day root-cause — the byte-REX law,
the base-park law, the prelude's missing method registration,
and the plain-impl SelfT substitution, each pinned by a fixture
the day added.

**The zero law's four roads** (2885623): the reviewed arc had
landed the wasm kernel pair only; the native printers and the
kerneltest vector still rendered the bare "0" — completed, and
the self canary re-pinned (62 bytes of zero-row stores).

**The bench line's registered tail** (f3668fe): the native float
text's integral fast path on both ISAs — an integer-only guard
(expfield ≥ 1023; q = 52 − p; the right-shift arm's
(t << q) == m' integrality test; the left-shift arm requires
expfield ≤ 1078 so the shift cannot wrap — the smoke's line-8
golden caught the wrap class whole). 1.9x on the integral bench,
zero regression on the fractional class, the smoke's f64 golden
grown to 24 rows.

**THE BYTE-REX LAW** (5d1a20b): json's fast path miscompiled on
amd64 — the gdb disassembly showed `mov %dh,0x0(%rdi)` with the
computed digit orphaned in %sil: a byte store's reg field
addresses spl/bpl/sil/dil only UNDER a REX; bare, it names the
legacy high bytes. Fixed in store_n's four forms and the three
latent mn twins. Any user program storing a u8 through a locally
borrowed slice under enough allocation pressure to draw rsi/rdi
for the value had silently corrupted the same way —
register-assignment luck, the worst class.

**THE BASE-PARK LAW** (50446bb): the registered selfcli
pinned-dyn trap ("wasm trap: stack underflow", pre-existing since
the parse slice) — emit_agg_ref_walk_mem consumed its riding base
address at the FIRST managed element's add, so a (string, enum)
tuple — the first row with a SECOND managed element — emitted
i32.add against an empty stack: invalid wasm, proven by
wasm-validate's three refusals and by the two-compiler split
(self's own emission of the same source was always valid; boot
was the broken road). The walk parks the base per element — the
enum walk's own law, finally mirrored.

**The prelude's missing method registration** (d07cea0): the
want-propagation debt (A8's registered row) was the first
witness of a wider hole — self's install_prelude never
registered impl METHODS into ck.pre.fns, so no prelude impl
method was callable by name on the self road (o.debug()
refused while boot answered). The A8 fixture had pinned a
DERIVED enum's own module impl, never a prelude one.

**The plain-impl SelfT substitution** (00e66da): the associated
lane's single-pick seat left a plain (non-generic) impl's
`-> Self` ret raw — ByteBuf.default() refused on self with
"'Self' has no methods" while the generic impls answered. One
gsub at the pick, pinned by tests/modsys/plainsel.

**E3 recast** (cec124d): native91 is now the reach map's GREEN
table (green on interpreter, wasmtime, and both native roads),
native91r holds the E1 remainder's named-refusal witness. The
amd64 run of the green table is what caught json's miscompile —
the fixture earned its keep the day it landed.

**The borrow-guard sweep** (d976225): every container loop in
std/collections rides local slice handles (Vec's
insert/remove_at/retain/sort_by/each/Eq/Show/Hash/Debug/Clone,
Map's keys/entries/values) — ~5.5ns/iteration off the walks. The
flight's own lesson: a stray `!` byte in one edited format call
(`format!(` — visually identical to `format(`) broke the parse
with a correctly-positioned, baffling refusal; found by
hexdumping a diff-flagged "identical" line.

**D1's check cut in three slices** (234d86c, 166e54a, 57aba4c):
the front half (the operator-trait table, the trait resolution,
the bracket law, the object-safety walk — both walkers, both
compilers, first-refusal-wins); the coercion slice (the
let-site pair coercion, the trait-declared method typing with
the bracket's pin substitution, the declaration seats keeping
the emit cut's named refusal) with **THE LOCAL-ROW SEAM HEALED**
— session 150's registered divergence, reproduced live (self's
lower bound the coerced let's concrete form and d.draw()
resolved STATICALLY where boot refused), then seated: an
annotated let's bind row answers the CHECKED annotation, and a
dyn-mentioning annotation refuses at the seam's own seat; and
§32.3's never-list (==/hash/{}/{:?} refuse at CHECK, identical
text both roads). Fourteen diag fixtures under
tests/diag/dynlaws. The emit cut rides the next flight with its
design note in the register row — a CHECK-SIDE DESUGAR (minted
vtable/pair structs, fn-value dispatch, zero emit changes).

Witness state at the close: selftest 2332/2332; suites corpus
46/46, lang 172/172, std 44/44, diag 311/311, modsys 19/19,
print 6/6, eq 7/7; batteries front 56/56, wasm_v2 12/12; the
parity legs tok 300/300, ast 305/305, typ 218/218; fmt fixpoint
green; wasm-validate clean on the touched surfaces; wasmtime
cross-runs matched; both canaries byte-identical.

### Session 153, cut 1 — the native root, and the json row's second cut (2026-11-12)

THE NATIVE ROOT. `f64_sqrt` had landed on the wasm road only: both
native isels refused it as "not in the integer slice", so a program
calling it could not be built for any native target. Both arches now
carry the four seats (validation, operand-use, emit; arm64 FSQRT,
amd64 sqrtsd). The first executable subtraction then exposed a second,
older defect: arm64's FSub base constant was 0x1E60B800 — an UNDEFINED
word — where the encoding is 0x1E603800, so every float subtraction on
arm64 was emitting an illegal instruction, and no battery row had ever
executed one (the lane's tests were additions and multiplications).
Witnesses: a `f64_sqrt(4.0) - 2.0` fixture exits 0 on native-mac-arm64
and under qemu for the amd64 ELF; two battery rows pin both encodings
masked (the SSE scan must tolerate the REX byte that appears above
xmm7 — the first cut of the scan missed it).

THE JSON ROW. Three phases measured separately (median 15, -O, startup
subtracted): build 8.5 ms, encode 39.9 ms, parse 26.1 ms of a 78 ms
bench. The encode phase was a per-byte `ByteBuf.push`, and `push`
called `ensure(1)` on every byte — an out-of-line call whose only job
was one comparison, 33 ns a byte. The room test is inline now and the
doubling moved to `grow_for`: 900k pushes 33.2 → 21.7 ms, the bench
78.1 → 62.0 ms. Then the escape walk stopped testing every byte: it
scans for the next byte that needs work and moves the span in one
`push_span` call (a new ByteBuf seat — `push_str(s[a..b])` would
allocate the slice per run, k.slice_copy's own law). The bench 62.0 →
60.5 ms, the document byte-identical (895711, checksum 959289.0).

THE RC FINDING (it closes the "elision headroom" line rather than
opening a cut). The interpreter's RHO_RC_COUNT numbers — json 15.4M,
hash walk 9.2M retains — were read as the compiled road's cost and are
not: a compiled call that reads a heap string and drops it costs 2.4 ns
TOTAL (1M calls: 7.6 ms against 5.1 ms for the same loop with no call),
so 15M pairs would be ~37 ms on their own and the whole bench is 60 ms.
The compiled emission already elides what the interpreter probe counts.
What is left in the json row is allocation-structural — a Map and a
format string per record, 20k of each — not retain/release.

Witnesses: suite 632/632, selftest 2332/0, diffself 60/60,
battery_native_v6 35/35 (two of them new), both canaries
byte-identical, fmt fixpoint on both compilers, INC_VTAG re-keyed.

## 2026-11-14 — the spawn-state law: the unaligned-atomic trap root-caused, healed both roads, and the contention row landed (E2)

The registered next flight ("a +1 audit of the capture-read ->
plain arg -> rebind -> guard's field read chain, lane by lane")
RAN — and dissolved its own hypothesis: every lane balances.
The audit's bisect probes, in killing order: an EMPTY spawned
worker still traps (the child never touches the guarded object);
spawn+join with no Mutex at all runs clean; a plain-field probe
shows the guarded value's CONTENT morphing into the post-join
printf's OWN builder header ("pre 11 22 / post 5 64" — the 5
tracks the format string's length byte for byte); an unsafe-seat
allocator probe shows a post-join alloc(8) returning the FIRST
heap block's address again; a direct state read shows
bump/end/heads all back at their initial values after join.

THE ROOT: a wasi-threads host (wasmtime -S threads)
RE-INSTANTIATES the module for every child over the SHARED
imported memory, and ACTIVE data segments re-apply at every
instantiation — resetting the allocator's state words under the
parent's live heap. The post-spawn allocations then hand out
addresses INSIDE live blocks; the post-join printf's builder
lands on the guarded value and the atomic lane reads builder
bytes as a pointer — "unaligned atomic". A bare-wat control
with a DEFINED (non-imported) memory shows no replay (the child
gets a private memory — which is why the import seat is the
convention, and why rho pays). Both earlier readings (crossed
closure identities; an RC over-release on the capture-read-to-
arg lane) are corrected — nothing over-releases, nothing
crosses; the allocator STATE itself was reset.

THE HEAL (both roads whole): the threads profile serializes
every data segment PASSIVE with a DataCount section, and
_start carries a memory.init + data.drop prologue applying them
ONCE — the child's instance never runs _start. The emit side
carries a MARKER op (OP_DATA_INIT_ALL) that expands at
serialization against the FINAL segment table — the literal
pool grows in a late pass, so any count snapshotted at emit
time misses segments (the first flight's lesson: its prologue
covered 2 of 8 segments and every print went NUL). Boot:
writer/loader/interpreter (the folding runner EXECUTES the
prologue — memory.init is bounds-checked per the bulk-memory
spec; data.drop a no-op) + the passive skip at instantiate.
Self: std.wasm's writer/loader twins, the ops/code/run triple,
the irgen marker. memory.init's LEB order — the data segment
index, THEN the reserved memidx 0 — pinned against wat2wasm
(`(memory.init 1)` emits fc 08 01 00; the first attempt had it
reversed and wasmtime read the memidx as 1).

THE CONTENTION ROW LANDED WITH IT: tests/threads/
sync_spawn_test.rho — two REAL threads x 150 guarded
fetch_adds through the helper's mut convention, n=300 stable
over five repeats, BOTH roads (the row the trap held behind
since its registration). battery_wasm_v2's shared-memory
post-pass row re-seated on the REAL threads build (a
hand-flipped shared module without the prologue strands its
segments unapplied — the old shape's own lesson).

Witnesses: the af3/af4 repros print clean both roads (child
done / n=1; RED under the fix's stash A/B); selftest 2342/0;
boot suites 650/650; wasmtime legs 45/45 + threads 5/5 + spawn
10/10; battery_wasm 16/16; battery_wasm_v2 12/12; fmt fixpoint
everywhere touched.

### Session 160, fourth wind — D2b CUT 3: the C-compiled helper dylib

D2b's original acceptance row ("a fixture calling libSystem's
strlen AND a C-compiled helper dylib") is whole on the mac lane:
--dylib=<path> (repeatable, flag order, a declared build input),
the compiler's own export-trie reader (dyld's edge shape: a
NUL-terminated match string then a TRIE-RELATIVE uleb child
offset — the first flight's char+len+substring guess was wrong
twice), one LC_LOAD_DYLIB per row with libSystem last, and
per-symbol ordinals in the bind stream and the undefined rows.
The selfcli threads DYLIB: lines; a dylib build rides the
sequential road. E2E: rho_helper_add/scale through a
clang-compiled dylib beside getpid — "helper ok" (native116 +
native116_helper.c; the smoke's leg compiles the helper); the
battery pins the reader + the ordinal law on a synthetic dylib.
Witnesses: suites 659/659, selftest 2342/0, battery_native
36/36, typarity 228/228, canaries byte-stable.

### Session 160, third wind — D2b CUT 2: the pointer seats (data_ptr + strlen E2E)

The C lane's pointer mint: intrinsics.native.data_ptr(buf) ->
ptr[E] — type-system §19.2's ONE non-fact entry (the facts'
catch narrowed to ids 56-58; data_ptr rides 61, past the futex
pair's 59/60). The lowering reads the buffer pair's data lane in
slice_ptr's own shape — the mac widening flips its carriers to
the 64-bit lane, so the stub's x0 arg rides the full pointer.
The road law: mac alone lowers it (road 3); the wasm roads
refuse through the facts split, the other native roads at
lowering by name — never a truncated pointer. The family rides
the unsafe window (ptr birth stays intrinsics-only, §19). E2E:
strlen over an explicit NUL-terminated buffer — native115's
third row, len 9 through libSystem; the battery's four-road row
widened to the refusal family (the message a road meets depends
on which seat the walk hits first). Witnesses: suites 659/659,
battery_macho 32/32, battery_native 36/36, typarity 228/228,
canaries byte-stable, fmt fixpoint, INC_VTAG re-keyed
(1287172222322816440).

### Session 160, second wind — D2b CUT 1: the mac C lane's first libSystem imports land

W.0.4.0h's decision closed, the session turned to D2 (the
release-blocking native C lane) and landed D2b's first cut on
the mac lane:

- **The law**: the two-segment extern's first segment reserves
  one value — "C" is the native C-ABI selector (spec.md §1.6's
  amendment + syntax §4.3). The C lane's seats are the scalar
  class alone (integers, floats, bool, usize, ptr[T], a
  payload-free enum); managed seats refuse by name on BOTH roads
  (boot's ck_c_lane_seat + the self twin — a rho_obj handle is
  never a C shape). The wasm road refuses the selector by name
  (boot's emit/import-walk seats + the self irgen's twin).
- **The crossing**: the self road's mac isel routes an ext:C
  call through a module stub (ADRP X16/LDR X16/BR X16, 4-aligned
  — the first flight trapped EXC_BAD_INSTRUCTION inside the pool
  before the alignment law landed), and the Mach-O writer pairs
  each stub with a dyld-bound GOT slot: a __DATA page,
  LC_LOAD_DYLIB (libSystem), the classical LC_DYLD_INFO_ONLY
  bind stream with the _-prefixed symbol (dyld's own leading-
  underscore law), an undefined-symbol row per import,
  MH_NOUNDEFS cleared — and the extern-free image stays
  BYTE-IDENTICAL.
- **E2E**: getpid (zero-arg) and abs (the x0 scalar seat) call
  into libSystem — "pid ok"/"abs=7", codesign --verify clean.
  tests/ir/native115.rho (the must-fail expect pins the wasm
  refusal; the smoke's new mac leg runs the live column);
  battery_macho's four-road row (32/32): mac deterministic pair,
  wasm + both ELF lanes refuse by name.

The flight's byte-level lessons, all healed in the landing:
ncmds grows by THREE (the __DATA segment counts — +2 dropped
LC_CODE_SIGNATURE and the kernel SIGKILLed an unsigned image);
LC_DYLD_INFO_ONLY is 0x80000022; the CS datasize and the
file_end/DWARF pads ride the shifted linkedit base. Witnesses:
suites 659/659 (+1 diag row), selftest 2342/0, typarity
228/228 + tokparity 321/321 + astparity 326/326, battery_native
36/36, battery_macho 32/32, both canaries byte-stable, fmt
fixpoint, INC_VTAG re-keyed (11499100281037113162).

### Session 160 — W.0.4.0h DECIDED: the value/view rows executed, the Map-key snapshot implemented and landed

The decision row the register held open for G6 closed. The RFC
(docs/design/value-model.md) was evidence-complete; the decisions
were executed on its own composed recommendation (candidate B)
with the owner absent — rows 1/2/3/5/6/8 RETAIN, row 7 RETAIN
(the grammar; D2 owns the additive seats and the C-ownership
pins), row 4 ACCEPT the SNAPSHOT, implemented in the same window:

- **§26-5 (new law)**: builtins satisfy Clone NATIVELY —
  x.clone() on the copy classes (the integer/float widths, bool,
  string) routes to the value copy. Both compilers: the
  satisfaction consults (boot ck_satisfies, self
  impls.satisfies), the call intercepts (boot check_call's
  method seat + Sem.builtin_clone + the emit arm — the
  receiver's own r-value read IS the copy, the +1 yield law;
  self callty's intercept + lowcall's twin — the class test
  rides check's re-exported ty_is_scalar).
- **The snapshot law**: Map/HashSet grow the Clone bound (the
  registered in-window breaking change — record keys hand-write
  their copy; string/scalar keys pay nothing through the native
  consult); put stores k.clone(); keys/entries/each (and the
  set's items/each) clone on the way out. The hole's own pin
  FLIPPED (vm_map_key_hole_test — original-shape has true now,
  keys()-mutation get 10); the positive law is
  vm_map_snapshot_test; the consult's pin clone_builtin_test;
  the named refusal diag map_key_clone_bound_test;
  native65/66/67 carry hand-written Clone impls (66's cycle
  panic unchanged — put hashes before it stores).
- **The flight's own find, healed in the commit**: a PLAIN impl
  method's `-> Self` ret on a match-arm-bound payload inside
  another impl body came back RAW on boot's method lane
  ("payload 1 of 'Chain' must be 'Box', got 'Self'" —
  pre-existing, minimized to a custom trait; self's ret seat
  already carried the law). Boot's pick now substitutes the
  non-generic method's SelfT ret with the receiver's type
  (00e66da's method-lane twin). Pinned by selfret_match_test.

Witnesses: suites 658/658, selftest 2342/0, all five
snapshot-family fixtures green BOTH roads (the four lang rows +
the diag refusal), fmt fixpoint on every touched file, INC_VTAG
re-keyed over the touched compiler+std set.

### Session 159 follow-on — GAP (b) CLOSED: the nested-closure mint runs whole

The registered gap — "a closure passed INTO a call inside a
spawned closure traps 'indirect call type mismatch'" (std.sync
cut 1, beside the fnref pre-scan's block-tail find) — is HEALED,
riding the spawn-state law's flight. The registered shape and
its variants all run clean under wasmtime -S threads, BOTH
roads: the capturing inner closure through a plain fn call in
the child (r 1 / n 7), the same through m.with (n 5), two
distinct closures into two calls (9 / 500), the sequential
closure-capturing-closure twin, and the closure-returning fn
(g4). The "type mismatch" reading was another face of the
segment-replay family — the mint's own lanes were audited
lane-by-lane in the same flight and balance. Pinned as
tests/threads/nested_closure_test.rho; boot suites 651/651.

(fn values in CONTAINERS remain the registered B7.5-part-3
refusal — Option/array fn payloads and elements refuse by name;
that wave is not this row.)

### Session 159, second wind — std.sync's futex backing LANDED: the hybrid acquire + the per-slot-sequence ring (and the count-only Channel defect it exposed)

The design's own follow-on ("cas spin, futex wait on contention")
is in: every blocking method now rides a bounded 64-cas spin that
parks on the futex seat once contention holds — the holder's
store + notify_all wakes the parked (the engine's bounded wait
timeout re-checks; a missed wake costs one cycle, never a hang).
Mutex.with, RwLock.read/write, Channel.send/recv all carry the
hybrid; close wakes every waiter class.

THE FLIGHT'S OWN FIND, healed in the same landing: the count-only
Channel ring (head/tail + plain cells) RACES ITS CLAIM/PUBLISH
GAP — the timing probe DROPPED a value (24 for 4+5+16): a
receiver read a cell before its sender's plain store landed, and
a sender could overwrite a cell its reader had claimed but not
read. The pre-existing spin version carries the same hazard; no
earlier fixture could express it. THE RING IS NOW THE PER-SLOT
SEQUENCE LAW (Vyukov's bounded-queue shape): cell i's FREE marker
for round s is 2s (even), its PUBLISH marker 2s+1 (odd); the
plain cells are safe under the sequence discipline alone. The
parity split is load-bearing — the naive s+1/s+cap markers
COLLIDE at cap 1 (the first flight hung there), and the count-
only ring is now a documented defect class.

Witnesses: tests/threads/sync_park_test.rho — all three park
lanes (two 50000-fetch_add mutex guards, exact 100000; the gated
rwlock write hold with the reader parking to 30000; the cap-1
channel's three handoffs summing 25), five repeats stable, BOTH
roads; sync_spawn_test still n=300 x5; the closed-law fixture
whole; boot suites 652/652; the wasmtime legs 45/45 + 5/5 +
spawn 12/12 (the park row joined the corpus).

REGISTERED (roads' mut-capture divergence, found by the park
fixture's self build): an inline closure calling a MUT-receiver
method on its CAPTURED binding passes boot and refuses on self
("'recv' takes a mut receiver; 'ch' needs a mut binding") — the
named-fn-with-mut-param convention (the call-site `mut` mark) is
the portable law; the divergence row rides E2's tail.

### Session 159, third wind — the roads' mut-capture divergence CLOSED at the self seat

The row registered with the park fixture is healed at its root:
the self lower's closure seat hard-coded `is_mut: false` for
every capture, so the body's re-type refused what the checker
(and boot's lvalue_root_local law) had accepted — an inline
closure calling a MUT-receiver method on its captured binding
bounced with "'recv' takes a mut receiver". The capture is a
READ of the enclosing binding and §14's mut-receiver law
resolves THROUGH it; the seat now recovers the original
binding's mut bit from the shared checker table (first match
from the top, the lookup_bind idiom). Pinned as
tests/threads/sync_mutcap_test.rho — the spawned worker SENDS
through its captured channel, got=7 both roads; the park
fixture's named-fn comment (the portable-law note) stays as the
documented shape. Suites 653/653; selftest 2342/0; the spawn leg
14/14 (the row joined).
