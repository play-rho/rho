# Status log — 2026-11-07 … the parking-law heal and the child re-flight's onion (live)

**LIVE** — session 131 and later land here in ARRIVAL ORDER (the
append convention sessions 101+ actually used). Sessions 128–134
moved verbatim to
[2026-11-06--11-08-s128-134-repayment.md](2026-11-06--11-08-s128-134-repayment.md)
at the 2026-11-08 cut (the ~1,000-line protocol boundary, D1's
law); sessions 116–127 to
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


### Session 136 (2026-11-08): THE CHILD RE-FLIGHT'S ONION — eight layers, the LANE MODEL at its heart, and the census that ended the comma-count era

The session opened clean (no uncommitted work; session 135's log
entry was the real debt, repaid as b3046ea). The re-flight over
4bd7eab (the par-serial-bundled tree) refused ONE NAME DEEPER
again and again — each refusal its own law the tree owed, the
onion the re-flight exists to peel:

(1) THE THIRD OFFENDER, par_serial (4bd7eab): the re-flight over
cb66173 refused the SAME fn name (par_main) — par_serial's
21-param call spilled 13 slots past the register classes; the
first ARG-WINDOW cut bundled par_link (25) and par_flatten (12)
but par_serial sat BEHIND them in the isel's walk order,
invisible until the first two healed. ParSerArgs carries the
state as ONE bundled reference (ParLinkArgs' own shape); the
head-rebind keeps the body verbatim — the six plain params the
body mutates rebind let-mut from the bundle directly (the old
`let mut X = X` shadow round would DOUBLE-DECLARE in one scope,
the boot build's own loud refusal); the write shares ride rho's
Vec aliasing whole. A tree-wide 20+-comma call scan confirmed no
fourth offender — a scan whose blindness layer (7) would expose.

(2) THE LANDING FAR SEAT (095bedf): with the count law satisfied,
the child's isel refused one law deeper — 'the arg window's
landing read is past the imm12 reach': a monster-frame fn (>32KB,
the split-frame shape) that ALSO carries spilled params reads its
window at [sp+fsz+8si], and fsz past 32760 busts the LDR imm12
reach. The refusal could not stand as law (a monster frame may
lawfully carry spilled params; the count law ARGWIN_CAP is the
window's whole contract). THE CURE is the split-frame law's own
arm at the prologue: soff past 32760 seats through x28 —
arm64_load_imm then the register-offset [sp, x28] loads (ldr
x11/s31/d31, three words tool-computed and pinned against the
system assembler beside the fp far path's own 0xF83C6BFD).
Empirically BOTH arm64 roads refused pre-fix and build green
post-fix (the landing block serves the mac and ELF fns both);
amd64's disp32 tail never refused.

(3) THE SLOT-READ FAR SEAT (ec63c22): the next peel refused the
TWIN law on the CALLER side — 'the arg window's slot read is past
the imm12 reach': a monster-frame caller passing frame-resident
args through the spilled window reads them at [sp+s+off]
post-sub, and a slot past 32760 busts the same reach. Both call
arms (the direct Call and the CallFn twin) carried the refusal;
both now seat the read through x28 — the SAME three pinned words
(one law, both sides of the window). native97 pins both halves:
monster17 takes 17 GPR params (9 spilled — the callee's landing)
and monster_caller keeps a 4300-local crowd live to the tail and
derives its 17 args LAST (THE COLORING LAW the first draft
taught: short args defined early recycle LOW slots — the far read
needs args minted ON TOP of a fully-live crowd); RED on each
pre-fix module verbatim, GREEN builds all roads, and the artifact
EXECS to the wasm road's own oracle byte-for-byte ('landing
r=1270799'). GATE leg 2j wires the fixture whole.

(4) THE ENV SHIM-PARITY LAW (e43e219): the isel then refused the
extern class whole ('call to ext:wasi_snapshot_preview1:
environ_sizes_get is outside the module' — the runner's RHO_FUEL
read rides environ(), and std.process's env family had NO native
lane). THE LAW: every seatless road answers EMPTY — the
interpreter's own deterministic shim, now the native roads' law
too. Four anchors in std.process (native_env_sizes/_get/
native_arg_sizes/_get, plain bodies calling the externs on the
wasm road); every call site intercepted at the native lower
(lowcall, the anchor law's own shape — the args evaluate for
their side effects, the answer the constant 0, so raw_list
returns the empty Vec without ever calling the get twin); the
native env seat (the RHO_FUEL lever's native lane) registered as
its own row — the shim is the honest interim. PIN native105 (all
four roads build; the mac artifact execs 'args 0 environ 0', the
interpreter shim's own line); GATE leg 2k. THE SANDBOX STALENESS
GOTCHA: a sandbox's std/ copy is a LIVE input — a cured module
over a pre-cure std still refuses; refresh the copy, never trust
its age.

(5) THE NATIVE READDIR SEAT (93c1822): one layer deeper the isel
refused std.fs's read_dir (path_open/fd_readdir) — the exact-case
probe law rides read_dir on the CHILD road too, and a shim-empty
answer would have SILENTLY re-opened the portability defect the
law exists to kill: this layer needed a REAL seat. k.open_dir
(darwin open with O_DIRECTORY=0x100000, io_open's path-copy
shape whole) + k.getdents (getdents64=344 into a below-sp raw
window, then THE DARWIN->WASI DIRENT TRANSFORM in place —
darwin's {ino@0, seekoff@8, reclen@16, namlen@18, type@20,
name@21} reshaped to wasi's {next=seekoff, ino, namlen, type,
name@24} — so std.fs's ONE parse walks both roads
byte-identically); mn grows ldrh_imm/ldrb_imm (clang-pinned
words, the compute-with-a-tool law); std.fs routes read_dir
through native_dir_open/native_dir_read, the errno riding home
negated through err_text (the suite's own red-then-green find,
509→511); the other native roads answer -1 (the refusal-by-value
law — the ELF twins' dirent layouts are the registered port).
Wired at every registry the par road carries (lowcall's anchor
interception, driver/native's wants_dir, par_main's w.dir + the
rt pushes, par_link's kernel allowlist). PIN native106 (read_dir
over the tree's own std/ — the interpreter cannot mkdir, the
refusal-by-value law's own consequence; count + membership flags,
host order never pinned; the mac artifact EXECS 'n=13 io=1 fs=1
proc=1', the interpreter's own line byte-for-byte). GATE leg 2l.

THE ONION'S CENSUS (why the tree should now mint): the child
closure's std surface swept extern-by-extern — collections/wasm/
hash/utf8 pure, io via the prelude anchors (seated), process
mkdir/unlink (anchored), environ/args (shimmed), fs.read_dir
(seated). No extern caller remains in the closure.

(6) THE CALLFN ARM BUNDLE — THE LANE MODEL (this session's
landing, the re-flight's seventh peel): full9 (the decisive
flight over the readdir-seated tree, 12:40) refused at the isel
walk's 3,205th fn — 'the arg window holds 12 slots; fn
…isel_emit_arm64' — and the named fn's body held NO 20+-comma
call: the fourth offender was invisible to the comma-count scans
because THE WINDOW COUNTS LANES, NOT PARAMS. The offender:
isel_emit_arm64's dispatch of isel_arm_callfn_arm64 — 18 params
seating 21 int lanes (lp: string is the Buf2 pair, 2 lanes;
pair: Val is an enum row whose widest payload is a string —
tag + 2 = 3 lanes whole; sixteen singles + one ref). The seating
order is the law's own teeth: a..f fill 6 GPRs, lp's pair fits
CONTIGUOUSLY in the last 2 (no spill — the contiguous-or-whole
law), then 9 singles + Val's 3 + the ref spill 13 > ARGWIN_CAP.
amd64 counts worse (6+15). THE CURE is the bundle law's fourth
seat: CallFnArmArgs carries the whole state as ONE reference
(ParLinkArgs' own shape, every field pub); the head-rebind keeps
the body verbatim; the call constructs the bundle at the dispatch
arm. PIN tests/ir/native107.rho — THE LANE-COUNTING CLASS's own
gate: 18 params, 21 lanes, the string pair seated contiguously,
the enum row spilled whole; refuses BOTH ISAs by name while the
comma count (18) reads legal under either seat+cap shape (20/18)
— a per-param miscount BUILDS this file and the battery row
catches it (RED = the law's own message verbatim; the wasm road
runs it fine, printing 125). PIN tests/ir/native108.rho — the
bundle's E2E twin: the same 18 fields as ONE reference builds
every native road and the mac artifact EXECS '125' (battery rows
carry the refusal + must-build pairs on both ISAs; GATE leg 2m
wires the bundle E2E). Witnesses: suite 511/511, typarity 192/192
byte-identical, canary pin identical, fmt fixpoint on all five
touched .rho files, boot build of the bundled tree whole
(4,761,864 bytes), INC_VTAG re-keyed.

(7) THE LANE CENSUS, AND THE ONION'S LAST TWO SKINS: full10 (the
re-flight over the CallFnArm tree, fix21.wasm) walked PAST the
seventh offender and refused one fn deeper — 'low_if$LowCore',
a GENERIC instantiation whose 7-param helper call the
name-indexed scans never see coming. The find forced the census
the comma scans always owed — a lane-model sweep of every fn
def and call site in the tree (strings 2 lanes, slices 2,
Option[T] = 1 + T's row, enums tag+widest-payload — Ty's own
App(string, []Ty, string) makes Ty a 7-lane row and Option[Ty]
8 — rows seating contiguous-or-whole against the 8 GPR / 8 FPR
classes; comments stripped before parsing, square-bracket
generics resolved, type-var params seated as the refs every
trait impl is). THE CENSUS FOUND EXACTLY TWO over-cap fns, both
invisible to every earlier scan: (a) low_arm — 7 params, 17
lanes (want: Option[Ty] is the 8-lane row, vreg: Option[u32]
the pair), group-seating 13 past the classes; LowArmState
carries the arm state as ONE reference (lw and the trait param
keep their proven seats), the head-rebind keeps the body
verbatim; (b) oin_bin_freeze2 — FIVE params, 14 lanes: two Ty
VALUES (7-lane rows both) after three singles spill 7+7; a
single Ty rides whole anywhere — the PAIR is the class;
OinBinState bundles the pair, ck keeps its seat. PIN
native109.rho (the wide-enum pair class's own gate: a user enum
mirroring Ty's App shape, two 7-lane rows spilling 14 past both
ISAs at FIVE params — the comma count reads tiny; RED = the law's
message verbatim, the wasm road prints 11) + native110.rho (the
bundled twin: builds every native road, EXECS '11'; battery rows
carry the pairs). The re-scan after both bundles: ZERO over-cap
rows tree-wide — the standing near-cap tail is dump_binder 11,
impl_trait_method 11, rc_op_names 11, vec6 at exactly 12 (the
cap's own edge, native38's shape). Witnesses: fix22 boot build
whole (4,764,864 bytes), suite 511/511, typarity 192/192
byte-identical, canary pin identical, battery_native_v4 17/17
(THE BUDGET LAW the first run taught: four build_native pairs in
ONE test block blew the runner's per-case instruction budget —
the census pairs ride their own blocks now, the fork-per-case
law's own shape),
fmt fixpoint on every touched file, INC_VTAG re-keyed twice
(9636628622547354164 → 6700457685262930258).

VERDICT: full11 — the re-flight over the doubly-bundled tree
(fix22.wasm) — GOOD, the child built: a 25,116,672-byte Mach-O
arm64, codesign-valid, MTIME-fresh against the sandbox clock —
the rot era's first COMPLETE tree-scale child build through the
self road (check, lower, reach, isel whole — all 3,208 fns, zero
refusals — emit, link, write), the onion's end.

The child park + legs 15/15b/16 + childcanary + W.rm's two
live-E2E riders (the per-record unlink and the asm sweep over
the minted child) ride the verdict.

### Session 137 (2026-11-08 night → 11-09): THE CHILD'S DEATH-WALK SEGFAULT — the fuse-adjacency law, found by forensics over a parked child, closed at both cmp arms

The lane-model arc's acceptance (full11's GOOD child, 25.1MB
codesign-valid) parked at build/ring and the legs refused to
ride: the child SEGFAULTS at native exec — k.release(0x2ffffffe9)
called from k.srelease(1) called from k.walk.56, fold_func's
death scope. THE FORENSICS: x27 is the UNIFIED base (the walker
table at x27+id*8 AND the managed heap above it), so a string
ptr lane of literal 1 lands at x27+1-0x18 — the fault address
bit-exact; k.walk.56's shape fingerprint (case0 Ret(Val.StrV) /
case1 Br's Vec / case2 BrIf(Val.StrV)) matched the Term walker;
and a write-watchpoint on the bad slot caught the whole life
story — the Term built by low_if$LowCore, the payload 1 written
by fold_func itself. THE BLOCKED-ERA FIND: the b4 child (d0e6ebf,
Nov 1) still execs green, but EVERY intermediate day-boundary
tree refuses to self-build at all ('unknown type LineNote'/
'GInst' — the parking-law blocker era's own refusals): the
245-commit window was STRUCTURALLY un-witnessable — no child
could exist between Nov 2 and session 135's heals, so the
native-codegen debt accumulated blind and surfaced whole the
moment the child could build again. The parent-commit flight
(93c1822's module over the same tree) minted a byte-identical
crashing child — the lane-model commit exonerated (its bundles
emit-inert on the native road too, the canary's wasm verdict
now triple-witnessed).

THE ROOT CAUSE, read straight off k.walk.56's case-2 arm: THE
FUSE ASYMMETRY. The compare's isel arm fused (skipping the CSET
materialization, flags only) whenever the block's TERM was a
BrIf consuming its single-use dst — regardless of what sat
between; the BrIf's emission arm fuses only when the compare is
the block's LAST inst (the flags die at every intervening
instruction, calls whole). The walker synth's nested-enum check
is exactly the gap's shape — cmp tag, #3; TWO k.release CALLS
(the two Vec field walks); then the conditional string release —
so the cmp emitted flags-only, the branch read a NEVER-WRITTEN
register (garbage), the garbage gate fired srelease on an
integer payload (the Val.Reg's reg number, 1), and the death
walk dereferenced x27+1-0x18. Both ISAs carried it (the amd64
twin's Jcc reads the same destroyed flags); every earlier
witness was blind to it because the only tree-scale consumer of
self's native backend IS the child — the invisibility class the
re-flight exists to end.

THE CURE is the FUSE ADJACENCY LAW at both cmp arms
(isel_arms_arm64 / isel_arms_amd64): fuse only when THIS cmp is
the block's last inst — the same law the BrIf emission already
applied (a vreg has one def, so last.dst == ins.dst names this
inst); everything else materializes through the CSET path. The
two sides' predicates now match exactly (amd64's cmp_may_fuse
on both, arm64's unrestricted fuse on both). PIN
tests/ir/native111.rho — the shape in miniature (the compare, a
CALL, then the branch): the pre-fix module's mac artifact prints
BOTH branches INVERTED ('ne:1 eq:1'), the fixed module prints
the wasm oracle line ('eq:1 ne:1') — the wrong-answer oracle,
sharper than the segfault it came from. Battery rows carry the
must-build pair; GATE leg 2n wires the E2E (three native roads +
the mac exec oracle).

VERDICT: full12 — the re-flight over the fuse-fixed tree
(fix24.wasm, minted fresh AFTER the INC_VTAG bump; the first
draft's fix23 predated it) — GOOD — the child built: a 25,116,672-byte Mach-O arm64, rc=0, the crash class healed at the artifact itself. The child parked at build/ring; legs 15/15b/16 GREEN whole over it (the ring's grandchild + native-on-native — the exact legs the crashing child died at; childcanary x3 agreement; inc-pair byte law x18 + every edit column)

The child re-park + legs 15/15b/16 over the fresh child ride
the verdict; W.rm's two live-E2E riders ride the next mint
window (the session-138 find: one of them was never landed at
all — the per-record unlink's story is the next entry).

### Session 138 (2026-11-09): THE RIDERS' FIND — the per-record unlink never landed; the wave-join retire law + its belt, closed over a fresh child with both live-E2E riders green

Opened at commit 59dda9e's tail (the fuse law whole) with the
W.rm riders registered to "ride the next child mint window" —
and the first rider's preparation found the row's own record
overstated by one arm: THE PER-RECORD UNLINK NEVER LANDED. The
claim ("the par waves' per-record unlink", among W.rm's landed
arms at 818acd2) has no code behind it — tree-wide, the only
unlink call sites were the two STORE sweeps in par_mint
(inc_store_sweep, inc_asm_sweep); the wave-join read sites
(w0/w1 in par_workers, w2 in par_skip) read each handoff record
and left every one on disk. THE LIVE EVIDENCE, measured: a
single hello-scale PARK:4 build through the freshly parked
full12 child left 46 parw records in its build/ (the full11
sandbox's two stale parw0 records were the quieter earlier
witness). THE STRUCTURAL BLINDNESS, mapped on the way: the boot
VM's prelude stubs native_fork() to -1 (the interpreted road
CANNOT fork — every interpreted build falls back to the serial
road, park silently ignored), wasmtime likewise, and the ring's
own legs request park=0 — the ONLY standing seat that forks
real par waves is inc-pair (gate leg 16) over the parked child.
No standing witness could ever have seen the accumulation; the
row's rider was the first instrument pointed at it.

THE LAW, TWO SEATS. (1) THE RETIRE: every wave-join read
retires its record — after a record's clean decode (tag-3 end
reached, r.err empty), the parent unlinks the handoff file
through the remove seat; a record whose decode FAILED stays on
disk as the failure's own evidence. Three sites: the w0
warm-gate join, the w1 per-ordinal join, the w2 isel-fragment
join. (2) THE HANDOFF SWEEP BELT — the first inc-pair flight
over the retire-law child left THREE parw0 rows behind on a
GREEN run (a flaky un-read record class; the records' bytes
decoded as well-formed ordinals whose join never reached them,
and the second identical flight left none): retire-at-read
bounds the litter, the BELT ends it — inc_handoff_sweep at
par_main's link close (beside the store sweeps) retires every
parw*/parip* row under build/ (the iprobe ships never had a
read-side retire at all and ride the belt whole; an early
refusal keeps its records as evidence — the conservative law).
battery_inc's twelfth row the white-box pin (two staged rows +
a stranger: the count exact, the strangers standing, the
idempotent clean-build answer 0 — its FIRST run went 11/12
against real leftover litter and cleaned it, the belt's own
live proof). THE STANDING GUARD: inc-pair's tail asserts zero
build/parw* after the whole discipline (RED against the
pre-fix child by the 46-record measurement, GREEN against the
belt).

VERDICTS: fix26.wasm minted from the twice-re-keyed tree
(INC_VTAG 16053087433614925753); full14 — the re-flight over
the retire-and-belt tree — GOOD — the child built: 25,116,672 bytes, rc=0 (the isel walk at 3,209 fns, the belt fn aboard). THE RIDERS over
the fresh child: (1) the per-record unlink's live E2E GREEN (a PARK:4 build through the child, zero parw litter, the artifact green);
(2) the asm-fragment sweep's live E2E GREEN (a cold PARK:4 mint, a body edit moving one fn's fdig, the orphaned fragment key RETIRED, fragments not accumulated, the artifacts exec'ing their oracles 15 → 25). inc-pair over
the re-parked child GREEN whole INCLUDING the litter assert (byte law x18, every edit column, the park gate); legs 15/15b re-green over the same child. The change is emission-inert
(the join lanes and the belt touch no emitted byte): canary
byte-identical, suite 511/511, typarity 192/192,
battery_native_v4 17/17, battery_inc 12/12, fmt fixpoint on
every touched file.


### Session 139 (2026-11-09): THE STANDING RED FOUND AND CLOSED — the A-class row's witness was stolen by the monster-frame rewrite (native112 restores it)

The 2026-11-09 02:45 gate flight died at leg 2b on
battery_native_v6's A-class row (27/28, time cap exceeded) — a
standing red since the landing/slot far-seat arc rewrote
native97 into the 17k-line monster-frame fixture (095bedf,
ec63c22). TWO defects in one: (1) the interpreted build of the
grown fixture outgrew the battery's 45s per-case cap (measured
live: a single amd64 build >55s through zz_selfcli under boot's
interpreter with the gate's full RHO_FUEL — the four-block split
alone cannot cure it); (2) the SILENT WITNESS THEFT — the row
kept building "native97" while the rewrite left the file without
a single Ref: the A-class RC elision's battery witness has been
a false pin since 095bedf, exactly the fixture-coupling class
the row riders keep finding (a law's fixture rewritten under
another law's name). THE CURE, the repo's own fixture-split
pattern: native112 restores the A-class Ref shape to its own
file, fresh bodies (Leaf/Branch, the clone chain, the shallow
alias, the mutation-through-alias, the chained call-form lane);
the monster frame keeps gate leg 2j (wasmtime, the 300s-per-road
seat). The battery row rewires to native112, one road per block
(the census-pairs budget law); GATE leg 2o is the standing E2E
the arc's own flights proved — all four roads build through the
self compiler and the mac artifact EXECS the wasm oracle
byte-for-byte (a racing interior drop prints zeros: the
allocator-exception law's wrong-answer oracle). Witnesses:
battery_native_v6 31/31 whole (was 27/28), the four A-class
rows green interpreted, leg 2o green standalone (four-road build
+ exec byte-law), wasm oracle = interpreter line byte-identical,
fmt fixpoint on both touched files, INC_VTAG re-keyed
(1163566445455717158; the battery edit is emission-inert by
construction — battery files sit outside the self module's
import graph). The full gate re-flight is the acceptance.


### Session 139b (2026-11-09, cont.): THE NATIVE ENV SEAT LANDS — environ answers the real process on the mac road (the RHO_FUEL lever's own lane)

The registered row (e43e219's own deferral: "the native env seat
is REGISTERED as its own row — the shim is the honest interim")
closes. THE CAPTURE: LC_MAIN enters with the C main convention —
envp in x2 — but the stub's first act is the window mmap whose
arg setup clobbers x0..x5; entry_stub_arm64_mac_env (wants_env,
the driver's own scan of k.env_sizes/k.env_get in the lowered
IR) parks envp in the CALLEE-SAVED x19 before the mmap and
stores it into THE ENVP CELL once x27 stands: [x27+0x7EFFFF8],
the guard band's top-8 — above the heap's seat-baked 0x7EFF8100
ceiling and below the pool's 0x7F000000 base, so no lawful image
can ever land there; wants_env 0 keeps the stub byte-identical
(every standing artifact unmoved — the canary BYTE-IDENTICAL,
proven). THE LEAVES: k.env_sizes/k.env_get (rt_arm64_mac, leaves
— x0..x6/x9..x14 scratch) walk the captured array under the
preview1 protocol std.process's raw_list already decodes. TWO
FLIGHT FINDS on the way, both the laws' own classes: (1) the
bare `return;` mid-void-fn DROPPED everything after it at
lowering — the env_sz_zero label never landed and the asm
refused 'unknown label' (sequential emission is the leaf law);
(2) THE I32-LANE LAW AT THE SEAT — the two offsets arrive on I32
lanes whose upper halves carry spill garbage (the caller loads
them 64-bit off i32 spill slots), so the folds read the 32-bit
register UXTW (add x5,x27,w0,uxtw — the words clang-pinned...
and hand-miscopied the first time: 2334943845 is NOT 0x8B204365,
the artifact's `add x5,x19,x12,uxtx#2` decoded the typo straight
out — the tool's hex goes in the comment beside the decimal
now). THE WIRING: lowcall's road-3 arm seats native_env_sizes/
env_get at the kernel (args lowered whole, the answer the call);
the args family and the ELF roads keep the empty shim (refusal-
by-value); driver + par carry the want end to end (the scan, the
rt push, both allowlists, both stub call sites re-derive from
the rt names). PIN native113 (environ count + the RHO_FUEL
read); GATE leg 2p the live E2E — 'env -i' prints the shim's own
line ('n=0 fuel=none', the parity law's stronger form: the real
seat's empty answer == the shim's), 'env -i RHO_FUEL=…' prints
'n=1 fuel=68719476736' — the exact lane the runner's case_fuel_of
reads, the operator's lever LIVE on the native child road; a
third multi-entry probe (A=1 B=22 RHO_FUEL=99 → 'n=3 fuel=99')
walks the get loop's NUL discipline. LEG 2K RE-PINNED: the mac
exec rides env -i (the parity line holds byte-for-byte under the
REAL seat). Witnesses: the four roads build native113 through
the self compiler under wasmtime; battery v6 whole green with
the env row; battery_macho 30/30; suite 511/511; fmt fixpoint on
all eleven touched files; INC_VTAG re-keyed
(1163566445455717158 → 9419773108344135764). The child's
re-flight over the seated tree is the acceptance; the args seat
and the ELF twins' live seats stay their own rows.


### Session 139c (2026-11-09, cont.): THE ARGS SEAT — argv rides the env capture (the family closes on the mac road)

The argv twin, landing on the capture the env seat just proved:
the stub's ONE wants bit now parks BOTH entry blocks — envp in
x19, argv in x20 (x18 is darwin-reserved, the thread pointer —
never touched), stored into THE ARGV CELL [x27+0x7EFFFF0],
the eight bytes under the envp cell in the guard band's top-16.
k.arg_sizes/k.arg_get are byte-for-byte the env twins' shapes
against the argv cell (argv is the same NULL-terminated array of
NUL-terminated strings; argv[0] the program name); lowcall's
road-3 arm widens to all four anchors; driver+par scan/push/
allowlists/stub sites carry the pair. PIN native114 (the count +
the last arg); GATE leg 2q the live E2E — './prog a b c' answers
'n=4 last=c' (the path-independent witness), bare './prog'
answers 'n=1 last=<the program's own name>' (the argv[0] row,
shape-pinned by the mac-arm64 suffix — the full path is the
runner's own, never pinned). Witnesses: four roads build native114
through the self compiler under wasmtime; the env seat regression
green (native113 under env -i RHO_FUEL); battery v6 whole with
the args row; suite 511/511; the canary BYTE-IDENTICAL (the
capture widens only wants-bit modules); fmt fixpoint on all nine
touched files; INC_VTAG re-keyed
(9419773108344135764 → 7486593871184089734). The env/args family
is now whole on mac-arm64; the ELF twins' live seats ride the
pending linux box.


### Session 139d (2026-11-09, cont.): THE REGISTERED PORT LANDS — read_dir on the ELF roads, live under docker on both ISAs

93c1822's own deferral ("the ELF twins' dirent layouts are the
registered port") closes: k.open_dir/k.getdents seat on both
linux roads, and the live E2E rides docker alpine on this host
(arm64 native, amd64 under qemu) — the same 'n=13 io=1 fs=1
proc=1' oracle line the mac road and the interpreter print. THE
LEAVES: openat(AT_FDCWD, path, O_RDONLY) + getdents64 into a raw
window below sp, then THE LINUX->WASI DIRENT TRANSFORM — linux's
dirent64 {ino@0, off@8, reclen@16(u16), type@18, name@19} reshaped
to the SAME compact wasi form every road emits (namlen has no
linux field: the transform strslen's the NUL-terminated name),
so std.fs's ONE parse walks all four roads byte-identically.
FIVE flight finds, every one a law of its own: (1) THE SYSCALL
TABLE IS NOT PORTABLE — 217 is getdents64 on x86_64 but
**add_key** on the asm-generic table (arm64's getdents64 is 61);
the first arm64 flight called add_key with dirent-shaped args
and its EPERM answer was the whole mystery — gdb's CATCHPOINT
named the call straight out; the io family's own numbers
(read=63/write=64/close=57) were the table hint sitting in the
dispatcher all along. (2) THE OSXFS LAW — docker-desktop's bind
mounts answer EINVAL to O_DIRECTORY on their own directories
(measured: flags 0 opens to fd 3, the bit gets -22; container-
local filesystems take it fine) — the linux seats open
O_RDONLY plain: the bit was a redundant guard, getdents64 itself
reports ENOTDIR, the error surface is unchanged on real linux.
(3) THE REGISTER-CARRIER LAW (arm64, twice): the type byte's
load must not ride the name-source base's register, and the copy
loop's byte carrier must not either — each collision crashed at
the second record (x13 held '.' once; the crash address decoded
the story). (4) THE BRANCH-FORM LAW (amd64): a single-byte
conditional (0x73/0x74/0x78) takes a REL8 — pairing one with a
rel32 note desyncs the whole stream; every branch in the leaf
rides the two-byte 0F 8x form (io_open's own precedent). (5)
namlen's wasi seat is out+16 — a bare [out] store wrote it over
next's low half and the parse walked garbage into the
out-of-bounds panic (the panic was DEFINED behavior — the
transform's output was the defect, the language held). PLUS the
osxfs probe table (the sandbox std's err_text instrumented with
E<n> rows — the honest errno readout no wrapper gives), and
clang-pinned words throughout (the mov rdi,-100 sign-extended
form: mov edi would zero-extend and the kernel reads the whole
dfd lane). GATE leg 2l grows the ELF exec rows (docker missing
or uncached = SKIP, the smoke's own law). Witnesses: both linux
roads exec the oracle line under docker; battery v6 whole; suite
511/511; the canary BYTE-IDENTICAL (the ELF seats are
emission-inert for the mac/wasm roads); fmt fixpoint on every
touched file; INC_VTAG re-keyed twice
(7486593871184089734 → 11155841088590320796 →
11356778297134423988 — the std.fs fmt fix rode between).


### Session 139e (2026-11-09, cont.): THE ELF ENV/ARGS SEATS — the fuel lever goes linux-wide, the _start stack walked into the bss

The env/args family closes tree-wide: every native road now
answers the REAL process. THE CAPTURE: linux enters _start with
NO register ABI — argc at [sp], argv at [sp+8..], envp past
argv's NULL — so the ELF heads themselves walk the block when
the module reads the family (the rt names carry the want; no
signature change, the driver's wants threading untouched). The
cells ride the bss head band: envp at 0x604070 / argv at
0x604078 (under the nalloc cell at 16512 and the statics at
16520; the 64MiB demand-zero bss exists whenever any k.* rides,
kcalls' own law). THE LEAVES: k.env_sizes/env_get/arg_sizes/
arg_get on both ISAs (rt_amd64_os/rt_arm64_os + both pt
dispatchers) — the absolute-cell twins of the mac leaves; the
args arrive on i32 lanes whose upper halves carry spill garbage,
so the folds read the 32-bit registers (mov r8d,edi / mov w5,w0
— the mac seat's UXTW lesson, live on both roads). FOUR flight
finds: (1) THE SP-SEAT LAW — in shifted-register ADD, X31 reads
XZR on BOTH operands; SP seats only as the immediate form's Rn
(mov x10,sp IS add x10,sp,#0) — the draft's reg-form add left
envp a small integer and the first environ() walk faulted on
it; (2) THE CALL-FRAME LAW — the amd64 head ENTERS through a
call (the exit tail sits between) and x86's call PUSHES the
return address: the block reads one slot up ([rsp+8]=argc,
[rsp+16]=argv, envp at [rsp+8*(argc+3)]) — the arm64 twin needs
no shift, BL parks the link in x30 and never touches sp; (3)
THE LABEL-NAMESPACE LAW — one Asm builder emits the whole rt
band, so twin leaves sharing label names resolve each other's
branches (the arm64 pair survived only by isomorphism's
accident); every leaf's labels now carry its own prefix; (4)
the count store's REX must carry BOTH R and B (45 89 18 — the
draft's 0x44 dropped B and stored to RAX's slot), and the get
loop's BUF CURSOR must advance (add r9,rdx — the draft never
moved it and every entry overwrote the buffer's head; the
per-entry markers read the last name first and the tails of the
overwritten ones behind it). The live proof under docker, both
ISAs: 'env -i' prints the shim's own line, 'env -i
RHO_FUEL=68719476736' prints 'n=1 fuel=68719476736' — the
operator's lever LIVE on the linux roads; './prog a b c' answers
'n=4 last=c' with argv[0] the full program name (the diagnostic
markers printed every entry whole). GATE legs 2p/2q grow the
docker ELF rows (SKIP when docker is away, 2l's own law).
Witnesses: all six exec oracles green under docker on both ISAs;
battery v6 whole; suite 511/511; the canary BYTE-IDENTICAL; fmt
fixpoint on every touched file; INC_VTAG re-keyed
(11356778297134423988 -> 2616177075585244751). env, args, and
read_dir now answer on every road the compiler ships; the
child's re-flight is the acceptance.


### Session 139f (2026-11-09, cont.): THE MODERNIZATION WAVE — 162 walks to for-in, the audit tool grown from three live lessons

The feature-usage audit opened the arc: W.R6's for-in lands in
0.2.3 and the tree never adopted it — 16 real uses against 799
handwritten 'while i < v.len()' walks. Spec R6 pins the safety
contract (for-in over a slice lowers to EXACTLY the handwritten
index loop — leg 2f's byte-identical law; immutable per-copy
element; length snapshots once), so every pure-read walk is a
mechanical rewrite. Five cuts land 162 walks: the pilot in
ckcache's digest walks (the strictest class — the store's
digests; 5), ckcache batch (12), fmt/check/replay (39), the
lower and par families whole (75), the batteries (31). THE
EMISSION LAW HELD THROUGH: the canary BYTE-IDENTICAL with fmt,
check, lower, and par modernized inside the building compiler —
the output is a pure function of semantics, and the semantics
did not move. THE GUARD, tools/loop_audit.py, grown from three
live lessons: (1) a pattern-regex rewrite SWALLOWED tail
increments and battery_ckcache hung on a real infinite loop —
the audit asserts every 'while VAR <' advances VAR inside its
own body; (2) the continue+count walk (its increment rides a
skip path the tail never sees) and the parallel-index walks
(pairs of collections walked seat-by-seat) legitimately keep
their indexes — the script now rejects ANY index reference in
the body, and the smoke's probe caught the masked-copy variant
mid-edit; (3) the compound-assignment increment ('pi += 1') is
a legal form the =-only scan first flagged — both accepted. The
standing rule, a sibling of the dead-use-row sweep's own law:
a pattern rewrite PROPOSES, the per-loop index-needs audit
CONSENTS, and loop_audit runs before any battery does.
Witnesses across the cuts: suite 511/511; battery_front 54/54,
ckcache 17/17, inc 12/12, ir 14/14, irser 9/9, selfrun 29/29,
selfrun_tail 26/26, kernel 2/2 (every converted battery green
under its own clock); self builds whole; the canary pinned
byte-identical; fmt fixpoint every file; INC_VTAG re-keyed at
every cut (final 11062245962196784545).


### Session 139g (2026-11-09, cont.): THE WAVE'S LAST CUTS AND THE STANDING HEALTH — 668 walks (84%), the converter as a tree tool, the smoke PASS

Cuts eight and nine close the mechanical mass: the comment-gap
variant (95 walks — commentary riding between the declaration
and the walk converts under the same guards) and the string
range-for (193 walks — 'while i < len(s)' with the body
addressing s[i] takes 'for i in 0..len(s)', the index staying,
the declaration and increment going). The range cut's own two
lessons, both caught by the standing witnesses before landing:
the JUMP walk (runner's fuel pre-scan assigns i = j past a pin's
text — a mutable-index shape the immutable copy cannot spell;
restored to while) and THE LOOP-EXIT REFERENCE (two std walks
used the loop's final i as their byte count — the value is
len(s) by construction, both now name len() directly; the suite
read 499/511 until the fix, then whole). The converter lands as
a tree tool — tools/modernize_loops.py, both shapes, the full
guard set, the standing rule in its docstring. THE HEALTH
CLOSES: the native smoke's fifth flight PASSES whole (240 legs,
the first full run since the seats landed — the earlier four all
died on the editor's own half-committed tree, the smoke's
rho-self probes read the live sources and every mid-edit run was
its own red herring; the discipline: smoke runs on a still
tree). The wave's totals: 668 of 799 walks (84%), net −1,900
lines across nine cuts, the canary pinned byte-identical through
every one, and the emission law proven at every scale (std, the
checker, the lower, the isels — all modernized inside the
building compiler, same bytes out). INC_VTAG's final key this
window: 188834166120232562 (eleven re-keys — every cut's fold).


### Session 139h (2026-11-09, cont.): the box named — the panic backtrace's ELF rows close under docker; the DWARF twin's first probe registered

The pending-linux-box register empties one row and names its
successor: docker IS the linux box (the alpine lane the smoke
itself rides), and the panic backtrace now execs under it on
BOTH ELF roads — the smoke's panicbt leg grows the twin rows
(rc 101, the panic header, the backtrace walk, >=8 resolved
frames, l11 innermost — verified live by hand first: 12 frames
on both ISAs, the symtab resolving name+offset per frame). THE
DWARF TWIN's first probe, honestly held: the same mint with
DEBUG:1 and PARK:0 (the serial road — the par ships carry no
marks, the registered behind) prints 'debug lines (2 marked
fns)' (the isel line maps ARE threaded) yet the artifact lands
byte-identical to the knob-off build — the three .debug_*
sections never append. The wiring LOOKS whole (selfcli's DEBUG
parsing, build_native_os_d's dbg, join_dwarf over syms/lines/
fm, elf_static_syms_d's debug_sections) — the break sits
somewhere between the isel's lines out-param and the writer's
payload, and pinning it is a debugging session of its own:
REGISTERED as the follow-up row (the gdb seat is ready in the
cached alpine-gdb images; the qemu ptrace quirk means the amd64
gdb rows may need the arm64 container).


### Session 139i (2026-11-09, cont.): THE REGRESSION THE STANDING WITNESSES CAUGHT — std/collections' range-for reverts, the root cause registered open

The full-battery sweep over the wave's tree read 22/23 green and
battery_ckcache 11/17 — the standing discipline did its work
(the per-battery wall clock, again). THE HUNT, four bisections
deep: the worktree probes cleared cuts three through eight
whole (17/17 each, with build/ck present — the sweep's first
worktree run had read 5/17 on a missing-store artifact, the
gate's own mkdir law forgotten in the probe); cut nine named;
the single-file revert of std/collections restored 17/17; the
single-FUNCTION transplant of Map.keys alone reproduced the
failure. THE FAILURE'S SHAPE: four cache-hit rows read '0 of 3
modules' (every digest misses) and two replay rows panic at 'a
node row never found its seat (rehash@0 kind 2)' — the
self-compiler's own ck chain, NOT the mechanism (inc-pair
GREEN whole over the parked child; keys probes behavior-correct
on both roads). THE REVERT: std/collections' seven range-for
walks (Map.rehash/keys/each, WeakVec.compact, WeakMap.put/view/
remove/compact) return to the while form — the wave's total
stands at 661 — and the battery, suite (511/511), canary
(byte-identical), audit, and fmt all hold. THE OPEN REGISTER:
the root cause is an interaction between the SELF compiler's
lowering (itself range-for modernized across its checker,
lower, and runner) and a range-for Map.keys INSIDE the compiled
std — the boot road compiles both shapes behavior-identical
(keys probes green both roads), the seed canary is std-free and
never saw it, and R6's byte-identical law is proven for the
same-shape pair — the failing pair is cross-shape (a for-walk
in std against the compiler's own for-walk lowering of its
consumers). The hunt needs a ckt-scale repro minimized to the
two interacting walks; REGISTERED as the wave's one open row.
INC_VTAG 3151478217890146022.

**THE ROOT CAUSE'S SHAPE, sharpened post-revert**: the failure
text names it — 'rehash@**0**' — the record carries a node row
at offset ZERO, and synthetic nodes are the tree's only zero-
span class: R6's for-in **desugars in the checker** (the
spec's own words), and the desugar's synthesized loop nodes
ride the checked tree std/collections now carries — into the
ck record (off 0, no source seat), and the replay walk hunts
every node row a seat in the real AST and dies on the
synthetic one. The while form synthesizes nothing. The hunt's
next step is one probe away: mint a one-for-loop module with
the knob on and read the record's node rows for the zero
offsets.
