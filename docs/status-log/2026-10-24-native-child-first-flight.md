# Status log — 2026-11-06 … the file-size repayment window (live)

**LIVE** — session 128 and later land here in ARRIVAL ORDER (the
append convention sessions 101+ actually used). Sessions 116–127
moved verbatim to
[2026-11-02--11-06-s13-repayment.md](2026-11-02--11-06-s13-repayment.md)
at the 2026-11-06 cut (the ~1,000-line protocol boundary, D1's
law); sessions 108–115 to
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


### Session 131f (2026-11-07): THE LOWER KNOT'S FOURTH CUT — the value family lands in ir/lowval.rho

Nine fns, 1,328 lines (the field/struct lanes, the operator
lanes with low_impl_lt, the closure pair); lower.rho 3,789 ->
2,473. LowExprCore gained its fourth seat (pop_scope_effects_w —
the closure pair's scope exit). The cut's own find, THE
RECEIVER-NAME LAW: the closure pair calls through its own state
copy (lw2) — the rewrite patterns now thread whatever receiver
the body holds. Witnesses: canary byte-identical, suite 493/493,
typarity 188/188, batteries 50/50 + 54/54, selftest 2285/0.


### Session 131g (2026-11-07): THE KNOT IS BROKEN — the statement family lands in lowstmt.rho, the callty sub-split lands in varty.rho, and the 2,000-line law holds tree-wide

The final cut: 13 fns, 972 lines (the statement family whole);
lower.rho 2,473 -> 1,514 — the 62-fn knot fully broken, the
seam measuring perfect (the family's only in-file cross-edge:
low_expr x15). The TAIL-SHAPE LAW gained three shapes in one
file (match-arm comma, bare tail expression, single-arg seat
call). The A-knot's family file had landed at 2,255 — its
variant/intrinsic half rides into check/varty.rho (868 lines;
callty 1,429). **THE REGISTER CLOSES: no source file in the
tree exceeds the 2,000-line law** — both "unbreakable" knots
broken by one method, every landing byte-proven against the
pin. The staged-modernization wave's architecture decision is
answered by construction: closure-parameter threading, five
lower cuts and one checker cut. Witnesses: canary
byte-identical, suite 493/493, typarity 188/188, batteries
50/50 + 54/54, selftest 2285/0.


### Session 131h (2026-11-07): THE LAST OVER-2K FILE — checktest_wr5 carved, the 2,000-line law holds repo-wide

The repo's final overage (boot's white-box W.R5 test driver,
2,385) cut at its family seam: the while-guard family (895
lines) to checktest_wr5w.c, the shared harness (sh/write_file)
and the one shared fuzz RNG lifted to checktest_i.h —
interp_i.h's cross-TU pattern, with the fuzz sequences preserved
(the roster order unchanged, the RNG state global). wr5 1,491;
**the 2,000-line law holds repo-wide, boot's C included**.
Witness: selftest 2285/0 (the roster runs the seats).


### Session 131i (2026-11-07, close-out): the coverage audit's refusal pin + the final gate green

The window's audit pass added the capability lanes' refusal
side: tests/diag/bounds_dispatch_miss — a method carried by a
trait the receiver does NOT bound refuses ('W' has no methods)
even though the concrete type the caller passes implements it
(the bound is the whole contract; the bounds-dispatch lanes the
file-size wave rides all close through this law). The fixture
first lived in tests/lang and the typarity sweep refused it —
refusal fixtures live under tests/diag (the sweep's own law,
re-learned). Suite 494/494, typarity 188/188, and the FULL GATE
GREEN over the final tree: selftest + suites + self white-box +
canary + fmt + 270 validated binaries + wasmtime corpus + full
map + dump determinism + port map + self lexer/parser/checker
parity + truncation fuzz + docs structure + the native ring CI
form + the incremental pair + the lldb debug seat.


### Session 131e (2026-11-07): THE LOWER KNOT'S THIRD CUT — the call/intrinsic family lands in lowcall.rho + lowintr.rho

Twelve fns, 2,244 lines, in two files (lowcall.rho 1,703 —
low_call, low_method, low_fn_value_call, low_pack_variadic;
lowintr.rho 860 — the intrinsic family whole with the atomic/
shared/scalar-hash/weak-get lanes and the thread pair);
lower.rho 6,018 -> 3,789. The closure grew twice at the flight's
own finding (the private leaves carry their own back-edges — all
twelve thread; the thread pair's only callers are low_intrinsic
— the closure law's move). LowExprCore gained its third seat
(low_variant_ctor_w, 5 edges). The sub-split keeps every file
under the 2,000 law, and the fmt-family handoff passes the
caller's wc onward — LowCore never leaks into a family file.
Witnesses: canary byte-identical, suite 493/493, typarity
188/188, batteries 50/50 + 54/54, selftest 2285/0.


### Session 131d (2026-11-07): THE LOWER KNOT'S SECOND CUT — the index/row family lands in ir/lowixe.rho

15 fns, 1,436 lines VERBATIM (low_index, low_index_store,
low_idx_slot — moved with the family, its only callers are here —
the array/tuple/enum/buf/impl lanes, and low_match); lower.rho
7,436 -> 6,018. LowExprCore grew its second seat
(low_block_value_w — the family's one non-low_expr cross-edge);
the unit real implements both seats by direct delegation. The
cut's own rewrite note: the match-head call shape needs wc
before the match brace (the statement-tail law misses it).
Witnesses: canary byte-identical, suite 493/493, typarity
188/188, batteries 50/50 + 54/54, selftest 2285/0.


### Session 131c (2026-11-07): THE LOWER KNOT'S FIRST CUT — the fmt family threads LowExprCore and lands in ir/lowfmte.rho

The A-knot's method, applied to the last wall at its
measured-perfect seam: the 7-fn fmt expression family has ONE
callee in the rest of the 62-fn knot (low_expr, 23 uniform
single-line back-edges) and 4 inbound sites — and since low_expr
carries no generics, the capability's real is a UNIT adapter
(LowCore { }, the facade Walk's own pattern). The seat lands in
lower_state.rho (the layer below every lowering file); the
family lands in ir/lowfmte.rho (1,678 lines, use block computed
from the bodies); lower.rho 9,026 -> 7,436 — the first cut into
the knot, both states byte-proven (threaded tree: canary
byte-identical, suite 493/493, typarity 188/188; moved tree: the
same set again). The knot's remaining seams are measured and
named for later windows (the index/enum/match/tuple/array family
~4,100; the stmt side 946 with 22/10 edges).


### Session 131b (2026-11-07): THE A-KNOT SPLIT — the call family lands in check/callty.rho and exprty falls under the 2,000-line law

The threading's payoff, one commit later: the five family fns
(2,191 body lines, VERBATIM) move to check/callty.rho with a
use block computed from the bodies' own references (52 rows, no
hand-picking); exprty 3,752 -> 1,621 — the A-knot is broken, and
the file-size register now holds exactly one wall (lower.rho,
9,026). The family imports neither exprty nor the facade — the
use cycle the threading existed to break. The split's own find:
the graft's owner lookup needed a CLOSURE rung (the family's new
home neither declares nor imports ExprCore, the adapter's own
name — the facade's clone re-checks run with alt_home=callty and
every earlier rung missed; defect 56's law, the walk the self's
lookup_type_closure has always ridden — the self twin needed no
change). Witnesses: canary BYTE-IDENTICAL to the pin through the
move, suite 493/493, typarity 188/188, battery_stmt 50/50,
battery_front 54/54, selftest 2285/0, fmt fixpoint on both
files.


### Session 131 (2026-11-07): THE A-KNOT THREADING FLOWN — the parked exprty call-family seam landed with all three registered checker laws healed, each pinned out-of-tree, and the canary byte-identical through the whole change

The next window executed the registered pick (session 130's
second half): the call-family seam threaded so the family can
split out of exprty at the next cut. The capability measured
MINIMAL, not assumed: every one of the family's 67 `wlk` uses is
a pure pass-through (51 to expr_ty_g, the rest to the inst
bridge), zero direct stmt-seat calls — so WalkCore carries four
seats (expr_ty_w + the three inst-bridge fns), not the parked
design's pass-through set; the parked block_ty_w/fn_check_w
seats measured empty. The comma law held exactly as registered
(single capability, single bound). The other two registered laws
turned out to be three defects stacked: (2) the lookup_type
alt_home-imports rung, the type half — healed on both twins,
pinned by tests/modsys/altty (RED pre-fix: 'Pair2' is not a
struct type'); (3) the gparam-receiver dispatch root-caused to
TWO layers — (a) the NESTED TEMPLATE law (an App targ carrying
the caller's free variable counted as bound; pick_overload
eagerly cloned inside the still-generic caller and the clone's
stripped gparams tripped the method lane's refusal — healed on
both lanes both compilers via ty_has_tvar/ty_has_var, pinned by
tests/lang/nested_tpl_law_test, RED pre-fix with the registered
refusal verbatim) and (b) the METHOD-LANE GRAFT (the facade's
pre-order-DFS clone re-checks run before the impl's home-module
impl-bodies pass grafts owner gparams, so the raw member bound
without an instantiation seat and the emitter refused —
pick_overload's §25 free-fn graft now has its method-lane twin
with the receiver stamp; the self twin needs none, its lane
already rides the owner's decl). Witnesses: the canary
BYTE-IDENTICAL to the pin through the whole change — the split
proof ran a laws-only tree against the pin (identical) and the
full tree against the laws-only tree (identical): the threading
is byte-neutral and no pin refresh rode the commit; suite
493/493 with both new fixtures, typarity 188/188 (both fixtures
riding the parity sweep), battery_stmt 50/50, battery_front
54/54, selftest 2285/0, fmt fixpoint on every touched file. The
split itself (the family file out of exprty, a pure move under
the closure law) is the next commit's own row.


### Session 128 (2026-11-06, the repayment window): FOUR WALLS DOWN + THE GATE'S OWN CATCH — the file-size debt repaid to two measured knots, and a latent boot UB found, root-caused and lawed whole

Opened with one uncommitted row (the out.txt manifest
catching up to the three diag fixtures of 2cc3292/52cd618 —
byte-identical regenerated, 483/483; 3bea84d). Then the
repayment window, the four walls in one arc, each its own
commit with the full witness set:

- **THE A64 CUT** (f9e8ec1): iselh_sel 2,321 → 1,880 UNDER the
  law + iselh_a64.rho 476 — the arm64 helper family that never
  touches selector state. THE STALE-HEADER FIND: the file's own
  header claimed a 2,211-line SCC by "three cycled flight
  boundaries"; the stripped-scan of its own graph finds 58 fns,
  ZERO intra-file cycles — the claim described the PRE-cut
  iselh.rho web. The wall was never a knot.
- **THE C TWIN** (2606ff4): check_stmt.c 5,427 → 1,142 +
  check_call.c 1,596 + check_pat.c 827 + check_wr5.c 1,886 —
  the C linker allows across TUs what rho's no-cycle law
  forbids; sixteen seats promoted through check_i.h's split
  block, GuardPair lifted with them, both canaries
  byte-identical.
- **THE CHECK CARVE** (038540d): check/lib.rho 7,004 → 5,711 +
  decls/audit/build/spawnsee.rho — the move-safe leaves only
  (the module-entry fns need fn_check from the facade: moving
  them is a use cycle both directions). The carve's finds: the
  facade's pub-use belt sits BETWEEN check_graph and ty_validate
  (a naive band cut steals it), and check_graph needed its own
  facade pub-use row for the batteries' qualified calls.
- **THE LOWER CARVE** (3aedf3e): lower.rho 14,846 → 12,490 +
  ir/lowhelp.rho 301 + lowpat.rho 966 + lowrow.rho 1,227. THE
  CLOSURE LAW: a family moves only as a CLOSED set — every
  intra-lower callee of a moved fn moves too, or the two use
  rows are a cycle; 34 hand-picked fns grew to 48 by closure
  before it flew.

**THE GATE'S OWN CATCH** (9f52d58): the full gate went RED at
leg 2b — irgen 0/7, macho 0/30, crashed children — while every
per-carve witness battery ran green (the witness selection's own
lesson: it never included irgen/macho). The bisect (clean
worktree legs) pinned the check carve; a standalone probe
reproduced single-process under lldb: emit_expr reading
L->offs[fi] with fi = **field_index's UINT32_MAX sentinel,
unguarded** — a wild read 16GiB out that only bit at -O2. Three
layers: the SENTINEL GUARD (name-fallback + loud refusal — the
pre-fix UB class killed); THE RESOLUTION LAW (decl-sensitive
emit sites answer through the checker's stamps first:
t->u.app.decl at ND_FIELD/ty_is_rc/struct_size_bytes, the
field's home next, the graph fallback last; audit.rho's dropped
'use modsys.Module;' — a name that appears only through CkGi's
field types, never as text — rides with it); and THE ORDER-PICK
HAZARD lawed in check.c ('Module' is ambiguous modsys-vs-
std.wasm ~180× per battery run through kind-only consumers; an
ambiguity-refusal was tried and REVERTED the same hour — it
broke ty_is_rc and the batteries trapped). The pin:
tests/diag/amb_type_emit_test.rho + the ambdup pair, the
pre-fix crash shape's positive twin. The suite stands 484/484,
selftest 2285/0, the whole battery sweep green, both canaries
byte-identical throughout.

The window's last hours: **boot's over-2k list EMPTIED**
(a257ddf) — checktest.c 3,218 → 849 + checktest_wr5.c 2,385
(the file-fixture white-box family, fifteen roster seats
through selftest.h's split block), riding the portmap regen
the gate's leg 9 demanded for the window's new fixtures; the
log's ~1,000-line cut flew in the same hour (sessions 116–127
verbatim to 2026-11-02--11-06-s13-repayment.md, 30ca32c).

THE REGISTER after the window: two standing walls, both
unbreakable by file layout under the no-use-cycle law (each
closes through the walk's own arms) — lower.rho's 62-fn SCC
(8,577 body lines) at 12,490 lines and check/lib.rho's 20-fn
SCC (5,983 span) at 5,711; their repayment is the staged-
modernization wave (closure-parameter threading or a
module-system change, docs-first). EVERY other source file on
both sides — rho and boot C alike — now stands under the
2,000-line law.

The evening's tail, per the design row's own pick (d694265,
keep carving toward the entry seam): THREE more lower carves —
7ef2f55 (lowfmt/lowcap/lowwalk, 12,490→10,754; NBld LIFTED TO
LOWHELP, a shared type sits at the layer below both the knot
and the leaves), 4fc7528 (lowidx/lowloop/lowstatic, →10,084),
1481151 (lowintr/lowgen/lowret/lowpeek, →9,484; GTgt rode
with lowgen) — the knot untouched, the file around it thinned
to 9,484, the helper DAG's longest chain now six nodes deep
(lower → lowret → lowcap → lowwalk → lowhelp → lower_state),
fifteen modules under the knot; ~24 scattered moveable leaves
remain the small tail for future windows, every cut witnessed
with the gate's own pair (irgen 7/7 + macho 30/30) in the
round.


### Session 129 (2026-11-06 evening): THE MOVEABLE REGISTER EMPTIED — lower.rho carved to the knot plus its entries

Opened with the uncommitted log row placed and measured
(348b82d — the tail paragraph moved to the file's end per the
arrival-order convention, the DAG claim replaced with the
measured six-node chain). Then the fifth lower carve, per the
design row's own pick, the whole scattered tail in TWO cuts at
pure seams, bodies VERBATIM under the closure law. CUT 1, THE
THEMATIC JOINS — seventeen leaves into the families they
served all along: ret_val_seat home to lowret beside the seats
it routes, pop_dead_scope to lower_state's scope stack,
impl_method_for with its ImplM struct to lowgen's resolution
family, array_elem_lanes to lowidx beside elem_width_of,
collect_cat_pieces to lowfmt's cat family, low_discard_val and
stamp_slice_walker to lowwalk (whose whole callee set was
already local), the zero_row pair and enum_eq_operand_owns to
lowrow, the six kind predicates and tiny constructors
(is_weak_ty, is_unsigned, st_name, is_row_val, ls_empty,
empty_names) to lowhelp, row_lanes_simple to lower_tymap beside
ir_ty — and the carve's own seven newly-dead use rows retired
with it. CUT 2 — ir/lowop.rho (compound_op, is_cmp_op,
cmp_kind, narrow_shift_count: the operator mapping leaves) and
ir/lowmetric.rho (newline_offsets, line_at, inst_count_of: the
source/IR metrics, the facade's three pub-use rows re-pointed).
lower.rho 9,484 → 9,036 — exactly the 62-fn knot (8,380 body
lines by the def-to-close count) plus its six entry fns; the
moveable register stands EMPTY by measurement (92 → 68 fns
defined, the closure scan clean). Witnesses: the suite 484/484,
the self canary BYTE-IDENTICAL, battery_irgen 7/7 + macho
30/30 + front 54/54 + stmt 50/50 + irser 9/9 + native 36/36;
fmt fixpoint on all thirteen touched files.

**THE FLIGHT'S OWN LESSON, lawed: the fmt in-place clobber.**
`rho fmt f > f` — the shell truncates the target before the
reader opens it — emptied the nine carved targets mid-flight,
and the clobbered witness round read GREEN by a VACUOUS cmp
(fmt of an empty file is empty; the fixpoint check compared
the file to itself through the same redirect). The recovery
re-extracted every block from HEAD's recorded ranges; the
standing laws it leaves: (1) every in-place fmt rides the
temp-file-and-rename shape (the overwrite-an-executable law's
own extension to source rewrites), and (2) the witness script
FAILS LOUDLY on red rows (rc != 0 or N/M mismatch), so a
broken tree can never again read as a green round.

LEFT REGISTERED for a coming window: the 29 use rows already
dead at HEAD in lower.rho (names the second-through-fourth
carves orphaned) — their removal needs the per-row
reachability audit the gate-catch law demands (a use row can
be load-bearing through field types without any textual
reference), never a mechanical sweep; and beside them the
check/lib.rho 20-fn knot's own tail — the modernization wave's
other half (MEASURED EMPTY the same evening: 25 fns = the
20-fn SCC + exactly the five module-entry fns, every entry
calling into the knot through fn_check — the file-layout
treatment was exhausted there all along, b16ceb4, and the
wave's remaining half is the registered (1)-vs-(3) decision
itself, docs-first).

**W.rm's asm-fragment index row landed** the same evening: the
fragments' sweep rides build/inc/asmindex — one line, the
build's namespace digest, written at the LINK's close through
par_link's mut copy-out (the manifest closes too early: rt
grows inside the link road; the fold — extracted to
par_mint.inc_namesdig, the ONE fold the wave and the sweep
now share — only exists at the isel's own seat), the sweep
composing every row's fdigs against the digest through the
ONE key road (iprobe_key_of moved to par_mint, cycle-free),
old-minus-new on the store sweep's own law; the namespace law
rides free (a digest change re-keys every path), cross-vintage
fragments stay for the manual valve, a rotten index reads
absent. battery_inc's TENTH row the witness (the plan's three
arms, two real removals against a shared-fdig survivor, the
index round-trip, the unhex edges); the live E2E over a minted
child rides the next mint window with the per-record unlink
(same row).

**THE RET-SEATS RESEAT probed to NOT-REPRODUCE and PINNED** the
same evening: the first cut's exact shape — IncRead { rows:
Vec[IncRow], coarse } returned by value from the io-reading
manifest reader — flew GREEN on BOTH read roads (the serial
gated-read whole, the brood road's read) inside the battery's
own module shape with RHO_TRAP_DEBUG armed, beside the row-arm
probe; the trap's signature (Vec.get → retain on garbage,
module-scale-dependent, standalone probes green) matches the
ORDER-PICK hazard's own — a same-named struct's layout flipping
between definer and caller seats a garbage field handle at a
wrong offset — and 9f52d58's resolution law landed AFTER the
find, the likely cure (unprovable directly without reverting
the law; the 52278a6 precedent's shape, closed by proof). The
PIN rides battery_inc's ninth row forever: par_skip.IncRead +
inc_read_full consumed through inc_row_map — the first cut's
own trap path; the production roads keep their HEAD Vec shape.

**The dead-row audit retired lower.rho's 29** (19bd61d): the
rows the second-through-fourth carves orphaned, removed on the
empirical road the gate-catch law names (boot build + canary +
determinism + the whole witness round). THE TREE-WIDE FINDING
measured beside it: ~5,321 dead use rows across libs/compiler
(the file-split era copied use blocks wholesale) — and THE
SWEEP LANDED WHOLE the same evening, six batches in one
session (ddba3f2 ir/+wasm 170; 3dfbe11 the check family 145
under the catch's own battery pair; aebc854 the driver 877;
6a33bec backends/native 889; adeb3b2 the par family 1,778;
a23d38f the batteries+zz 1,461; ecbef8a the cascade tail) —
5,350 rows retired, every batch proven on its own surface, and
THE AUDIT LAW'S LIVE PROOF riding the sixth: battery_stmt's
resolution-ladder row went RED at "emit: no comparison step
for 'Sem'" — the swept use-check.Sem row had ZERO textual
references in the file, yet the emitter resolves the prelude's
Sem comparison through the importing battery's use block, the
exact audit.rho mechanism; the row restored, the whole leg-2b
equivalent run green (ALL TWENTY-THREE battery files), and the
standing law the find pins: a textual dead-row scan may
PROPOSE removals, only the emit road may CONSENT. One row in
all of libs/ stands flagged today — that Sem row, kept
deliberately as the law's own monument.

**THE CHECK KNOT BROKEN before midnight** (the wave's decision
row written 2657f7b, its stage 1 AND stage 3 flown the same
night): the threading (df5c8a8) put a WalkStmt/WalkExpr
capability param on every fn of the 20-fn SCC — the param named
wlk because the file's own `w` is the want-unwrap idiom
(Option.Some(w) arms everywhere, the first flight's collision
caught by the compiler) — the twelve cross-seam seats calling
through the traits, the three public fns wrapped on the Walk
real so the 71 oracle calls and the five entries never saw the
capability; the split (9d3b5ad) then moved at the seams:
check/walk.rho (the traits, the layer below both sides),
check/exprty.rho (the 15-fn expression side, 3,756 lines — the
new standing wall, the A-knot), check/stmtty.rho (the 5-fn
statement side, under the law), and check/lib.rho itself
5,744 → 1,189 lines — THE FIRST KNOT UNDER THE 2,000-LINE
LAW. Byte-law proof at every stage: both canaries
byte-identical, typarity whole (162/162 at the threading,
183/183 at the split), the suite 484/484, the six-battery
round green twice, fmt fixpoint. The window's standing walls
at close: lower.rho's 62-fn knot (9,008) and exprty's A-knot
(3,756) — the register that opened the evening with "two
unbreakable walls" now holds two MEASURED, BREAKABLE ones with
their seams named.
### Session 130 (2026-11-07 night): THE LOADER ROW WHOLE ON BOOT — six commits, the self-built canary's regression found and three of its four layers healed, and the exprty tail carve re-flown at last

Worked per the standing directive (perf/refactor priority, the 60s
command cap via background alarm batches, no workflows). The
session opened on the registered loader sibling-import row
(d33c3ab) and closed it on the boot side whole:

- **9b45124** — a GENERIC fn through a module binding
  (`use a;` + `a.f(x)`) refused 'expected T' in BOTH compilers;
  the generic now rides the inference machinery (boot's
  pick_overload lane, the self's module-lane candidate loop, the
  lowerer's low_generic_target replay), and the self's inference
  lanes lost the blind pt_is_var rebind (same_t(1, "s") once
  passed with T both i32 and string). Tests: tests/modsys/qcall +
  tests/diag/qcall_generic_type_test.
- **ab93f6b** — THE CANDIDATE SET IS A SET: call_candidates
  double-collected the facade-imported decl (alt_home + imports)
  and the check split's own lib.rho made every clone re-check of
  the threaded seam refuse 'ambiguous stmt_check' — THE
  SELF-BUILT CANARY's first regression layer, landed unnoticed at
  9d3b5ad because the split's witnesses flew boot-built canaries
  only. Test: tests/modsys/candset (red proven by stash).
- **e1cea08** — PUB USE BINDS INWARD (spec §6): resolve_pub_use
  once filled reexports alone; a facade's own body refused its
  own published surface ('unknown function dbl', the native
  facade's Vec[LineNote] = canary layer 3). Both loaders twin the
  puts. Test: tests/modsys/facade_selfuse (all four forms).
- **3644f78** — the template ctx's associated-ctor ret binds the
  owner's variables from the want (canary layer 2; a grafted
  ret Vec[T] once stayed raw — no small fixture reaches the graft
  state, the canary leg is the witness).
- **fc3e055** — THE EXACT-CASE PROBE LAW (the row's find 1,
  boot's half): name-derived module probes answer by the BYTE-
  EXACT directory entry (readdir + d_name); the case-insensitive
  shadow-capture reproduced RED verbatim. The SELF loader's twin
  is the row's open half (needs a directory-listing io seat).
  Tests: tests/diag/casefold_shadow_test + casefold_miss_test.
- **4034100** — THE EXPRTY TAIL CARVE RE-FLOWN: the inst family
  (160 lines, verbatim) to check/inst_family.rho, exprty 3,888
  -> 3,752; the re-flight's own find THE ALT_HOME IMPORTS RUNG
  (a clone re-check resolves body names through the home's
  DECLS only — the moved family's names refused from the
  facade's scope); canary BYTE-IDENTICAL both sides of the move.

**The A-knot threading, measured and parked**: the call-family
seam threaded whole and reverted clean — three checker laws
measured (the comma law, the lookup_type alt_home-imports rung,
the gparam-receiver dispatch), all in docs/development.md with
the instrument. The self-built canary's layer 4 (cross-package
signature-carried type validation) remains, registered. Suite
490/490, typarity 186/186, the six-battery round green, the full
gate green over the final tree.



### Session 132 (2026-11-07): THE RUNG-(3) IDENTITY LAW LANDED WHOLE — variable identity at every inference seam, both roads, and W.weak's accessor rides it in

Four commits. (1) Boot's core: fresh tvar names at the seams
(ren/subs/back, the read-out wash, the projection law — bounds
verify and the enum payload checks read the declared-keyed
projection), pick_overload + the method lane + ck_subst_ret; the
push wall fell (Vec[weak[T]].push(weak.from(t)) inside a generic
body — green; the bare-T twin still refuses — pinned by
weak_generic_push_test + weak_push_bare_test). (2) The literal
seams (enum payload, struct field) + the identity fixture; the
first cut's own find: the fresh table must never cross the seam
(the payload checks read the outer subs and stopped
substituting — the suite's own family caught it). (3) Self's
mirror: stateless fresh keys (the binding vectors are
positional), the associated lane's '#O'/'#T' split, the §25
rebind's double-wrap root (owner vars bind BEFORE the Self
graft), the literal lanes GAINING the unify discipline, and
unify_into's Weak/Shared/Atomic arms — the one-cut law honored.
(4) std.collections.get_weak landed (shape (a)), both roads,
the fixture + floor row. The acceptance answered by
construction: the deref-hang and the occurs-false-refusal
programs are both green with no patch at all. Witnesses: suite
498/498, selftest 2285/0, typarity 188/188, batteries 54/54 +
50/50, both canaries byte-identical through the whole arc.


### Session 132 (cont., 2026-11-07): THE SIBLING-IMPORT ROW CLOSES — the module-binding rung lands on both roads

The parked row's last half: a clone body's QUALIFIED call
through the home's module import (`aux.aux_id(v)` at
`use whomod.aux;`) refused 'unknown name aux' at every
instantiating site. The rung (miss-only, both roads): the
qualified path's HEAD falls back to the ALT_HOME's imports —
ck_resolve_path's qualified walk and resolve_path's one-hop
lane, the unqualified rungs' own law. The form audit corrected
the first drafts (§2's module-first rule: unqualified use of a
module-bound name refuses identically on both roads — now
pinned by tests/diag/mod_import_unqualified_test + the wrefmod
module dir, the ambdup pattern). Fixtures: tests/modsys/whomod
(both import forms) green on both roads + the floor row. The
row's four corners (module/item × qualified/unqualified) all
pinned. Witnesses: suite 500/500, selftest 2285/0, typarity
189/189 (the new fixture entered the sweep, parity held),
canaries byte-identical, batteries 54/54 + 50/50.


### Session 132 (cont., 2026-11-07): THE COVERAGE PASS — four latent generic-instantiation defects healed, the edge battery pins the lanes

The identity law's edge battery (two-tvar dances, same-named
generic-in-generic, transitive bounds, weak[weak[T]], tuple
returns, tuple patterns) found four PRE-EXISTING defects: boot's
clone_subst missing ND_TUPLE (kind-40 death) and ND_PAT_TUPLE +
dropping the let's pattern (lost binders); self's ty_gparamize
missing the Tuple arm (render-identical ret refusals — the fresh
twin had copied the gap, both gained the arm together); self's
satisfies missing boot's whole law (scalars/strings native for
Show/operators, Eq's DEFAULT as satisfaction §10/§15) and
bounds_ok missing the transitive §8 arm — a default-Eq aggregate
through a bounded generic refused on self while boot answered
green. Fixture: tests/lang/generic_identity_edges_test (six rows,
both roads) + the floor row. Witnesses: suite 501/501, selftest
2285/0, typarity 189/189, both canaries byte-identical, batteries
54/54 + 50/50.


### Session 132 (cont., 2026-11-07): WeakMap closes shape (b) whole; the peeked-Option row carries its first flight's data

WeakMap[T, K] — the strong-key/weak-value registry (parallel
Vec storage; the payload law made remove() a rebuild since
Vec.remove_at answers the refused Option[weak[T]]); put replaces
on key, view answers a VIEW (the seating law), len compacts
first, and the compaction law is WeakVec's own. Shape (b) of the
W.weak companion register CLOSES: WeakVec + WeakMap whole, both
roads, the rc ledger pinned in both fixtures. The peeked-Option
ownership row (registered earlier the same night) gained its
first flight's data before that landing: the kernel retain-on-
Some alone balances all four consumer forms; retiring the match's
peek_keep seat corrupts the binder arm reads (the park window
fires before the read) — the remaining seat named, the flight
reverted green. Witnesses: suite 503/503, selftest 2285/0,
canary byte-identical, batteries 54/54 + 50/50.


### Session 132 (cont., 2026-11-07, the night's last arc): THE PEEKED-OPTION OWNERSHIP LAW LANDS — the read-arm's remaining question closed, both roads

Three seats + one polarity find: the kernels RETAIN on Some
(build_weak_get's if-result ref lane — the wasm kernel on both
compilers and the native twins, arm64 calling fn_k.retain and
amd64 moving rax before the tag clobbers it); the match's
dedicated scrutinee keep RETIRED on both roads (the generic
managed-enum park owns the scrutinee's death); the compare's
operand walk releases peeks (enum_eq_operand_owns true
unconditionally — the tag-only consumer's leak, the W.0.2.3h
rejection, closed by the same law). THE POLARITY FIND: local 2
is the ALIVE cond — the first cut rode dead-polarity arms and
every Some answered ref 0 (the binder read pool-header bytes,
the 16 signature up and down the weak family). Witness:
tests/lang/weak_peek_own_test — all four consumer forms plus
the fn-RETURN lane balanced through the drop oracle, both roads
+ the floor row; suite 504/504, selftest 2285/0, six batteries
whole, both canaries re-pinned once with double-build
determinism, the linger wat refreshed. The during-drop sentinel
holds through the law (§24-5's fixture green both roads).


### Session 133 (2026-11-08, early): THE SHADOW-HOME LAW — a clone's free names resolve through the home first, both roads

Session 131's registered hazard re-measured: the mixed-type pair
refuses, but VALUE shadows silently miscompiled (seven()+1
answered 101 at a site declaring its own seven). The law: the
home's scope answers FIRST (decls, imports, consts, overload
sets — the marker binds so the site's arms never join), the
site's bindings only on the home's miss. Boot: ck_home_type +
ck_home_value + the qualified head, all home-first under the
alt_home guard. Self: lookup_type, resolve_path's value arm
(seats the value-form rung self never had), the qualified head,
and call_candidates HOME-EXCLUSIVE. Fixture tests/modsys/
shadow_test + the shadow/shaux tree (real sibling at the home's
base-1, fake at the site's) — six forms green both roads, the
site's own semantics untouched. THE FIND registered for its own
row: the consumer-side p.x read is stamp-correct on boot,
name-resolved on self (pre-existing at HEAD, non-generic repro
`getx=7 own=true`) — the payload-stamp gap, docs-first. Also
this window: battery_native_v5's ownership-law re-pins
completed (f20b14b — the amd64 Some arm, the arm64 branch
offset, both ISAs' None-arm payload-zero pins) and the vtag
re-keyed (1577125168145737452). Witnesses: suite 505/505,
diag 231/231, selftest 2285/0, typarity 190/190, batteries
front/stmt/ckcache/inc/macho/v5 whole at gate fuel, BOTH
canaries byte-identical, floor row green.


### Session 133 (cont.): W.weak closes whole; the W phase file cut; the companion edge battery

The row's last open question (the RC follow-on) answered by
construction (the wrc ops disjoint from the rc windows; the
standing batteries carry the non-regression continuously), the
edge battery pins the empty containers, double-compact
idempotence, the null-view element, and the replace-release path
(both roads + floor row), and phase-w-production.md cut at the
soft boundary (1413 -> 506; the landed records verbatim into the
weak-cut archive and the new rung3 records archive, one pointer
per block). Also this window: lowixe's tier-B fmt tail healed
and the vtag re-keyed (16201949676245394578).


### Session 134 (2026-11-08, early): W.paystamp LANDED WHOLE — the payload-stamp law, both roads

Session 133's registered find, closed in one arc (the docs row
first, then three cuts): Ty.App gained the DECLARING-PATH stamp
seat — App(string, []Ty, string), '' = unstamped — the
layering-law mirror of boot's t->u.app.decl (ty sits beneath
parse; a Node/Module seat would invert the layering, the path
string recovers the TypeSym through the home's own scope).
CUT 1 (6058a46): the mechanical wave, 126 sites (112 in the
compiler graph driven by the compiler's own arity errors, 14 in
the standalone battery drivers the zz_selfcli check never sees);
same()'s App arm ignores the seat (boot's ty_eq law), the wire
forms never read it. CUT 2: THE WRITER rides the syms build's
second pass (syms build in EVERY road — fresh, cached, replay,
lowering — so fn_type_of always sees stamps; a check-phase-only
writer would go stale on a cache hit) resolving every
declaration signature's App names at the DECLARING module's own
scope (decls, item imports, prelude — never alt_home, never the
graph ladder); THE SUBSTITUTION LAW threads the stamp through
ty_gsub/ty_self_subst/ty_gparamize/ty_gparamize_fresh; THE
READERS (boot's resolution-law order) consult stamped_ts first
in the check field-read lane (field_ts_ty, both arms one body)
and the lowering's layout_for (layout_ts). The registered
miscompile DIES: p.x answers 7 on both roads (was true on
self), the layout-confusion variant (site {x: bool, y: i64}
over the home's one-field struct) REFUSES with boot's exact
text, the store lane rides the same consult. CUT 3: the audit
closed BY MEASUREMENT — the METHOD lane refuses loudly on both
roads (ambiguous + the operator-trait home law), the STRUCT and
ENUM PATTERN lanes name-resolve IDENTICALLY on both roads (a
shared design law — patterns name types at the consumer like
literals; registered as the row's design note, any future
stamp-first pattern law is its own row), the enum gray zone
(same variant names, different payload widths) agrees
byte-for-byte; the site's Pt gained a leading pad field so the
payload rows pin the OFFSET law, not just the width. FIXTURES:
shadow_test's payload rows (7 7 9 9 — the generic clone's and
non-generic twin's direct reads, the store, getx agreement) +
the refusal fixture shadow_payload_refuse_test.rho (beside the
shadow tree — module paths are directory-relative, tests/diag
cannot reach it) + typarity.sh's general expect-exclusion law
(a refusal fixture refuses by design, no tree to dump; session
131i's directory form was the special case). Witnesses: suite
507/507, modsys 12/12, diag 231/231, selftest 2285/0, typarity
190/190 byte-identical, BOTH canaries byte-identical through
every cut (the pin held through writer, readers, and both
re-keys), fmt fixpoint on every touched file, the batteries
whole at gate fuel (front 54/54, stmt 50/50, ir 14/14, irgen
7/7, irser 9/9, wasm 15/15, wasm_v2 12/12, native 36/36,
ckcache 17/17 — the replay agrees with the live stamps, macho
30/30, selfrun 29/29, kernel 2/2, inc 11/11 over the re-keyed
tag 7067084216767067028), the floor re-host green on both new
rows.


### Session 134 (cont.): the coverage pass — three wrapper edges probed, all green, all pinned

The stamp law's unpinned edges, probed and promoted to fixtures:
(1) the PRELUDE-SHADOW edge — a site declaring `struct Option`
   against a home signature riding the ?i32 channel REFUSES on
   both roads (the site's struct is not an enum; the refusal is
   loud, never a silent steal) — pinned by
   tests/modsys/shadow_prelude_refuse_test.rho through the
   SHARED substring "is not an enum" (the roads' full texts
   differ; the verdict does not);
(2) the WRAPPER row — []Pt crossing a signature (v[0].x reads
   the home's fields, 3 4 on both roads; the writer's Slice
   recursion carries the element's stamp);
(3) the GENERIC-INSTANCE row — Box2[Pt].v.x through the site's
   shadow (9 on both roads; ty_gsub's arg threading carries the
   instance arg's stamp into the projection).
The shadow tree gains the seats (opt7/mkpts/Box2+mkbox2); the
suite 508/508; the floor manifest carries the new refusal row;
opt7's fmt canonicalization (?i32 is Option[i32]) caught by the
fixpoint check on the seat itself. The method/pattern/enum
lanes of the audit stand as CUT 3 recorded them.


### Session 134 (cont.): the register's bookkeeping — W.rm and the 0.3.0 release row flip

Two rows whose acceptance landed sessions ago, flipped with
their records verified arm by arm: W.rm (the io.remove seat —
the seat on every road, the battery + port-map rows, the par
waves' per-record unlink, the mint sweep, and 30600ca's
asm-fragment index; the two LIVE-E2E riders — the per-record
unlink and the asm sweep over a minted child — were never the
row's acceptance arms, they are confirmation seats riding the
next child mint window, and the struct-by-value reseat behind
the find was probed to not-reproduce and pinned in session
129) and N1.0/N1.x 0.3.0 (the tag v0.3.0 cut 2026-10-28,
98c2982, in master's history). The open register now: N1.x's
linux roads (blocked on the linux box), W.register 0.4.0,
W.ffi-native, W.ulc, W.0.5 windows.


### Session 134 (cont.): THE FULL GATE GREEN over the final tree — and the gate's own expect-exclusion law

The close-out flight: the full gate over everything this window
landed (paystamp whole, the coverage rows, the register flips).
The first flight failed at its own build-legs — leg 5
(wasm-validate over every binary) and leg 8 (dump determinism)
glob tests/modsys/*_test.rho, and the payload-stamp REFUSAL
fixtures refuse by design (there is no binary, no typed tree).
Both legs gain the expect-exclusion law typarity.sh already
carries (grep '^// expect:' -> skip) — the general form: a
refusal fixture that must sit beside its module tree (module
paths are directory-relative) is lawfully excluded from every
build-or-check-everything leg; leg 4 (fmt, parse-only) needs
none. The quoting find, the flight's own: an apostrophe inside
a sh -c '...' body (leg 8's) terminates the quote — bash -n is
the pre-flight. THE SECOND FLIGHT GREEN WHOLE: selftest 2285/0,
suites + corpus, self white-box 487/487 (waves of four), BOTH
canaries byte-identical, fmt fixpoint tree-wide, 280 validated
binaries, wasmtime corpus, the full map, dump determinism, port
map, self lexer/parser parity, truncation fuzz, self checker
types parity 190/190, docs structure, the native ring CI form,
the incremental pair, the lldb debug seat.


### Session 134 (cont.): the store lane's pins — the audit's last unpinned edges

The refusal-coverage audit over the payload-stamp law's lanes
found two unpinned edges, both probed green on both roads and
both pinned: the SITE-ONLY FIELD STORE (p.y = 1 through the
site's wider same-named struct refuses with the read lane's
exact text — shadow_store_refuse_test.rho) and the GENERIC
CLONE'S STORE (mkpt(5)'s clone stores 21 through the home's
i32 field — shadow_test's tail row, the clone lane + the stamp
consult together). Suite 509/509; the floor manifest carries
the new refusal row.


### Session 134 (close): the second full-gate flight green over the complete tree

The store-pins commit landed after the first full-gate flight,
so the close re-flew the gate over the complete tree: GREEN
whole, all 27 legs (selftest 2285/0, the suites 509/509, self
white-box 487/487, BOTH canaries byte-identical, fmt fixpoint,
280 validated binaries, wasmtime corpus, full map, dump
determinism, port map, lexer/parser parity, truncation fuzz,
checker types parity, docs structure, ring CI form, incremental
pair, lldb seat). The window's register: W.paystamp LANDED
WHOLE, two rows flipped on verified acceptance, three tool laws
(typarity's expect-exclusion, the gate legs 5+8's own, the
manifest regeneration), and the perf shelf measured empty.


### Session 134 (cont.): THE PARKING LAW'S BLOCKER FOUND — the wasmtime-lane child build refuses the self tree's own check, instrumented to the chimera-params class

The toolchain-parking law demanded a parked child after this
window's source-changing landings; the wasmtime lane (the
sandbox method: /tmp copies of libs+std, own build/selfcli.txt,
wasmtime --dir ., boot-built self.wasm driving the
native-mac-arm64 build) REFUSES: "check: unknown type 'GInst'"
— PRE-EXISTING at 7040faf (the whole session's landings reproof
innocent: the same refusal on the pre-session tree), invisible
to every standing witness (no gate leg compiles the self tree
through the self checker — leg 15 skips without a parked child,
and the child is what's broken: the loop the parking law
exists to break). THE INSTRUMENT (sandbox-only probes,
eprintf in the disposable tree copies): the refusal is
ty_validate at the fn-check PARAM loop; fmt_hole's params are
PERFECT at the syms build and at fn_check_g's entry, and the
CLONE fmt_hole$LowCore (the unit adapter's instantiation,
lower.rho) validates a CHIMERA bucket — u32,u32,u32,Val,Node,
usize,Node,usize,GInst,Val: params from SEVERAL fns mixed in
one walk, ten for a six-param fn; the ORIGINAL's own param loop
then sees a corrupted slot moments after its entry dump showed
six perfect params — mutation DURING the interleaved walk. The
GInst carrier is a PIN (stmtty's let-pin writes the inferred
type into s.ty_ann; a later walk re-validates it as an
annotation at its own module's scope — session 130's
REGISTERED layer 4, "cross-package signature-carried type
validation at the checker", exactly). The refusal NAME varies
with the entry (Vec under lib.rho's entry, GInst under
zz_selfcli's) — an order-dependent shared-mutation, the
registered A-class's own signature. THE BISECT vehicle
(/tmp/psg/bisect_child.sh: worktree → make → boot builds
self.wasm → sandbox copies → wasmtime build → grep) validates
GOOD at c61f27f (the ring close, 9.9MB child) and at 3854366;
the full bisect c61f27f..7040faf is in flight at this entry —
the breaking commit lands in the next entry. THE RIDERS BLOCKED
with it: the child park, gate legs 15/15b, childcanary, and
W.rm's two live-E2E seats all wait on the heal.


### Session 135 (2026-11-08): THE PARKING-LAW BLOCKER HEALS IN THE OPEN — three self-vs-boot divergences closed whole, the par family's ABI debt reshaped, and the child's check phase passes at tree scale for the first time in the rot era

The blocker's registered hunt ("the breaking commit lands in the
next entry") resolved differently than the bisect expected: the
worktree bisect over (cdad3eb, 7ef373d] ran with the corrected
no-arg vehicle, and its FIRST verdict (f0d4711 BAD) was the alarm
cap, not a refusal — a cold child build under contention wants
more than the 1500s wasmtime cap (the re-verify at 2700s ran;
verdict recorded below). The direct hunt went BETTER: five probe
rounds over the mini-tree closure (use ir; + the check family —
the refusal reproduces at 15-module scale in ~10s) took the
refusal from "unknown type GInst" to the SEAT:

(1) THE PINNED-ANNOTATION LAW (0fba6cc). The instrument chain:
ty_validate's refusing arm prints cur_mod/cur_decl (lowfmte,
fmt_hole) — the ORIGINAL fn, its own module; fn_check_g's param
loop prints perfect params; the LET validate lane prints the
pinned annotations (sig: bool, v: Val, g2: GInst — none are
source annotations); the pin-writer probe prints the same off
(22719) minted FIRST during the CLONE's re-check at lower.rho
(fmt_hole$LowCore, spans copied); the statement-sequence probe
shows the whole subtree from off 19016 walked TWICE. The shape:
`let pair = if ... { ... let g2 = lw.ck.ginsts.get(gi).get();
... }` — the let-pin (the types dump reads the node) makes the
UNANNOTATED let read as annotated mid-statement, and the confirm
pass (written for source annotations) re-walks the whole
initializer, re-validating every inner pin as a user annotation
at the site's own scope. dc7be37's LowCore carve moved the ginsts
scan into lowfmte.rho whose COMPUTED use block (built from source
references) never bound GInst — the name rides INFERENCE only
(the element type of ck.ginsts). Boot never re-walks: check_stmt.c
captures `ann` before anything, validates only `if (ann)`, and
ck_expr carries the want on the ONE walk (boot's pins live in
the sem seat). The fix is boot's own shape — `had_ann` captured at
entry gates the confirm — and it HALVES the expression work on
every unannotated let (the redundant confirm was a full second
walk; a quiet perf cut that rode the correctness fix).

(2) THE TRAIT-DISPATCH CONSULT (125550c). With check passing, the
child refused one layer deeper: `stmt_check$Walk: no method
'expr_ty_w' on 'Walk' lowers here`. The df5c8a8 capability
threading made the checker's own fns generic over Walk/WalkExpr;
the impls live in check/lib.rho (the facade) while the split
files' clones (the homes lower_into uses) import the family's
items directly — the impl is INVISIBLE at the clone's lowering
scope. The checker resolved the call at the CONSUMER (the clone
re-checks at the site); boot lowers from the sem's resolved seat;
self re-resolved at the wrong scope. The consult: on empty scoped
candidates for a VALUE call, scan the impls table GRAPH-WIDE for
a plain impl targeting the receiver (the home-module law makes
the (target, method) pair unique — drop_impl_for's own shape);
generic impls keep their dedicated mint lanes (5c's law).

(3) THE EXACT-CASE PROBE LAW, PORTED TO SELF (125550c). The trait
fixture's site `use traitlane.Greeter;` refused on self with
"'Greeter.rho' is package-private" — on a case-insensitive
filesystem the plain read opens the differently-cased sibling
greeter.rho, the shadow-capture the loader row's own find
registered (session 130 landed boot's byte-exact directory
probes; self's readable() was never ported). The facade's pub use
re-export was the lawful answer (spec §6's publish-outward
monopoly) — boot green, self red, a mac/linux portability defect.
try_base's four name-derived probes and resolve_pub_use's five
now answer by the byte-exact directory entry (std.fs.read_dir,
cached 'e:'-keyed on the graph's probe map); the entry path, the
reserved std/ layout and the once-per-build seats stay plain —
boot's own partition.

FIXTURES: pin_confirm_test.rho + pinhome/ (the inference-only
payload home, prelude-Option-based — the typarity sweep's own
byte law caught the first draft's std-pull: the sweep excludes
std-using fixtures because the roads key std paths differently,
and the exclusion greps the site file, so the TREE must stay
std-free too) and trait_lane_test.rho + traitlane/ (the Walk
shape in miniature; RED on the old lowerer, RED on the old
loader, GREEN on boot and the fixed self). Witnesses per commit:
suite 510→511, typarity 190→192 byte-identical, batteries
(stmt/ckcache/front/inc) green, canary byte-identical through
both re-keys, fmt fixpoint, INC_VTAG 7067084216767067028 →
15998055218499123816 → 3097543570893066099.

(4) THE EMIT LADDER'S IMPL ARM (b46df53). Each landing peeled one
layer and the child refused one deeper: the consult resolved the
lowerer's own lane, then the ORACLE hit the same gap at the
checker's method_ty ('no method expr_ty_w for Walk', probe-pinned
at stmtty off 2673 — the lowerer re-types through the checker),
then the BOUNDS check ('Walk does not satisfy WalkStmt' —
satisfies → has_visible_impl, scoped to from). The law that
closes the CLASS is ty_validate's own emit-ladder precedent
(boot's ck_lookup_type_emit): on the lowering road the resolution
is graph-wide. impls.rho grows ladder_impls — has_visible_impl,
has_visible_impl_hand and impl_trait_method answer graph-wide
under ck.emit_ladder (set by lower_fn_all_t2_d and the clone
re-check, never at declaration time); the checker's consult
(method_ty's fallback, renamed impl_lane_candidates) takes the
same gate and grows the GENERIC arm — the checker's pick mints
the instance through the registry bridge, and the lowerer's
generic-owner lane resolves it by the receiver's args, so the
Walk tie (impl[W] WalkCore for ExprCore[W]) rides the existing
machinery with no new mint lane. THE MINI TREE (use ir;) builds
GREEN through the self road whole — 10,154,915 bytes, the first
self-side compile of the threaded checker's own closure.

(5) THE PAR FAMILY'S ARG-WINDOW RESHAPE (cb66173) — the
re-flight's own find, the tree's ABI debt named by the child's
native isel refusal: par_link's 25-param call spilled 17 slots
past the register classes (the isel's window caps at ARGWIN_CAP;
the family grew past it session by session), and par_flatten sat
EXACTLY at the cap, zero headroom — the par road compiles at tree
scale through NO standing witness, exactly the blocker's
invisibility class (every gate leg that could catch it rides the
parked child, the thing that was broken). Both fns take their
state as ONE bundled reference now (ParLinkArgs / ParFlatArgs,
every field pub); a head-rebind keeps each body verbatim (the
fields become locals at the door), and rho's Vec aliasing carries
the mut-param write shares whole — rt/pstrs/ndout pushes inside
par_link land in par_main's handles exactly as the old mut
params shared them (the rebind law's own shape, 7ef373d's
precedent at par_rwmac). The calls pass the mut view (the
call-site law). Witnesses: suite 511/511, typarity 192/192
byte-identical, canary pin identical, fmt fixpoint on the three
touched files, boot build of the reshaped tree whole.

THE BISECT LEDGER: the corrected no-arg vehicle ran over
(cdad3eb, 7ef373d]; its first verdict (f0d4711 BAD) was at first
reading the alarm cap, but the 2700s re-verify WEDGED the same
way — the f0d4711-era driver busy-loops after 'rho-self: open
failed' post-isel (no artifact) — a genuine BAD, the verdict
accidentally right. 2e14dbb GOOD (11,665,408 bytes). The watchdog
vehicle (bisect_child5.sh: poll the log, kill on the wedge
signature, let the artifact decide) then landed c4b5cbf GOOD
(11,763,712 bytes) and one more alarm-BAD at 4c966c8 (mid-lower
at amd64_isel — slow build under contention, NOT a refusal) —
the run stopped there: the remaining range is (c4b5cbf,
4c966c8] with one unproven verdict, and the direct hunt
superseded the archaeology (every class the bisect was hunting
is healed at HEAD by the three landings). FIRST-BAD for the
record: the layer-3 LineNote class entered somewhere in
(cdad3eb, 7ef373d], most likely the file-size-carve era; the
registered range stands narrowed at (c4b5cbf, 4c966c8].

(6) THE PAR FAMILY'S THIRD OFFENDER (4bd7eab) — the re-flight
over the reshaped tree refused one name deeper and named
par_serial: the 21-param call spilled 13 slots past the register
classes (par_link's 25 and par_flatten's 12 were bundled in the
first cut; par_serial sat BEHIND them in the isel's walk order,
invisible until the first two healed — the onion the re-flight
exists to peel, the acceptance the first cut's own message
named). ParSerArgs carries the state as ONE bundled reference;
the head-rebind keeps the body verbatim (the six plain params
the body mutates rebind let-mut from the bundle directly — the
old shadow round would double-declare in one scope, the boot
build's own loud refusal); the write shares ride rho's Vec
aliasing whole. A tree-wide scan for 20+-comma call lines
confirms no fourth offender outside the battery fixtures that
TEST the refusal. Witnesses: suite 511/511, typarity 192/192,
canary pin identical, fmt fixpoint, boot build whole
(4,702,093-byte module), INC_VTAG re-keyed → 4186481760747982108.

The re-flight over 4bd7eab's tree is in flight at this entry;
the child park + legs 15/15b/16 ride its verdict.
