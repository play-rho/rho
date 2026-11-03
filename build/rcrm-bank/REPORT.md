# RC RE-MEASURE (weak/release-aware) — S1.3 CUT 4 item 3

Date: 2026-11-04 (session 119). Tree: HEAD 8df725e (S1.3 CUT 1-3 +
CUT 4 spec retirement landed). Worktree: /tmp/rcrm (clean checkout;
the main tree carried CUT 4 item 1's WIP and was never touched).
Prototype re-flights: /tmp/rcrm-xfer (8df725e + 91fc264 cherry-pick,
clean), /tmp/rcrm-pin (8df725e + 8041099 cherry-pick as d5a55ad,
clean). Reachability note: the case file called both commits
hash-reachable only, but the stale worktree registrations
(/tmp/rcwt at 91fc264, /tmp/rcpinwt at 8041099 — prunable, working
dirs gone) still hold them as worktree HEADs; this campaign added
tags `rc-proto-xfer-91fc264` / `rc-proto-pin-8041099` as the durable
belt beside that (refs only — no files moved).

## Why a re-measure was owed

W.weak's own row (phase-w-production.md:320-323) promises "the RC
campaign's follow-on re-measured weak-aware (the no-go'd transfer
classes re-histogrammed with weak views in the corpus)", and the CUT 4
register (:667-669) names the weak/release-aware RC re-measure as a
remaining item. Both original no-gos' premises were rewritten by later
landings:

1. THE TRANSFER NO-GO (status-log 2026-10-29..:591-615; 119 fixtures,
   293 fns, 5,271 RC ops; transfer-dead pairs NINE, ~0.2% of uncut)
   premised its law on "reads always retain, a bind's +1 never moves
   to a consumer; the only transfer seats are call args/params, the
   return tail, field stores, GSet's rhs". S1.3 changed exactly the
   read/return seats: the projection is a SELECT (the projected
   element's +1 passes to the consumer bare), return/field/elem stores
   are retain-on-copy (C1-C9/D1-D3), and managed-slice/enum block
   deaths left the IrOp.Release population for the walker-table stamp
   (lower.rho's stamp_slice_walker). The old histogram's denominator
   and taxonomy were both stale.
2. THE PIN NO-GO (:691-710; 131 fixtures, 5,744 ops; 684/686
   sibling-broken temps are read-into-TRANSFER, 2 borrows remain,
   ~0.05%) stood on the same read-retain-no-move premise; the SELECT
   law could rewrite the 684.
3. W.weak landed whole (weak[T], wrc seats on every road). wrc pairs
   are IrOp.Retain/Release on Weak vregs, refused by rc_elide_ty_ok's
   law (driver/lib.rho's header: a +0 copy would sit a W-form
   truncation on a full-width view pointer) — a population the old
   histograms never contained because the corpus had no weak views.

## The instrument (banked: instrument.diff, default OFF)

`RC_DUMP` in driver/lib.rho (const, 0): every UNCUT Retain/Release
eprintfs one `RCD <dir> <fn> ty<k> imm<n> owns<n> brk<cls> xf<n>`
line (vreg class w/r/b/f/s/o; the tier-3 first-breaker class in the
session-93 taxonomy — release / store / slotset / call / callfn /
other / blkend / tyrefuse / budget / noowns; and the 91fc264
transfer probe verbatim: breaker is EXACTLY Release(r), term Ret(d),
whole-fn name-exclusivity r==2 d==1 over rc_name_bump — the
prototype's own admission, lifted seat-for-seat so the dump counts
exactly what the cut would admit). `RCS W <fn> <n>`: the WalkStamp
census (walker-routed block deaths — S1.3's families leaving this
population). `RC_DUMP_SEL` in lower.rho (const, 0): `RCS S <fn>
arr|tup` at the two SELECT projection seats (low_array_ix's
lane_elem_managed guard; the tuple-ix ty_agg_managed guard).

The RC_DUMP=0 stream is behavior-identical to the landed pass (the
instrumented tree compiled zz_selfcli to wasm cleanly flags-off; the
rc_name_bump/rc_name_bump_term walks are the only additions and are
const-gated; IrOp/Term enums are byte-identical between both
prototypes' parents and HEAD — verified by diff before the lift).

## Corpus (rebuilt — the original fixture lists are wiped)

The original 119/131-fixture lists died with /tmp/rcwt and
/tmp/rcpinwt (empty skeletons verified this session; /tmp/rc-report
and /tmp/rcpin-report empty; build/rc-bank, build/rcpin-bank gone).
Reconstruction: tests/ir whole (133 .rho — the family every XFER-hit
fixture of the original record lives in: native15, sliceelem,
strings all present), the 13 weak fixtures (tests/lang/weak_*.rho),
and the S1.3 family (tuple_agg_release/witness, tuple_field_walker,
tuple_slice_cell, enum_slice_cell, walker_word_zero,
strong_cycle_leak). 153 fixtures total; agg_return_audit_test is
excluded (CUT 4 item 1's in-flight WIP, another task's own).

Driver: boot (worktree make) compiles zz_selfcli to wasm in ~1s;
wasmtime 40.0.0 hosts it; per fixture a build/selfcli.txt request
`build / <fixture> / TARGET:native-mac-arm64` (the worktree's OWN
single-flight seat — the main tree's seat untouched throughout; the
selfcli lock law never engaged because the main tree seat was never
written).

## THE HISTOGRAM (new world)

153 fixtures run; 150 with a non-empty RC population; 1 native isel
refusal (pre-existing on HEAD, both flag states, identical
diagnostic): tests/lang/weak_none_aggregate_test.rho (isel_arm64:
"slot_get rides the row surface ... kind 0 at base v218 enum4").
tests/ir/enums.rho also refuses native (a row call result exceeds the
ret seats) — it never produced an artifact in either prototype state.

- **RC ops (uncut population): 8,128** — retain 2,378, release 5,750.
  fns seen 353 (user 336, prelude 17). Family split: tests_ir 6,683 /
  weak 949 / s13 496. By vreg class: Buf2 4,442 / Ref 3,309 / Fn2
  180 / **Weak 197**.
- **WEAK-REFUSED bucket (the W.weak promise's own number): 197 ops**
  (87 retain, 110 release; 157 in the weak family, 40 already in
  tests/ir). Every weak retain's breaker class is `tyrefuse` — the
  W-form truncation law refusing at the type gate, by design. The
  class is 2.4% of the population; it is a RECORDED mass, not an
  elision opportunity (the law keeps them whole deliberately).
- **Retain breaker taxonomy** (2,378 retains): noowns 1,035 / other
  747 / blkend 383 / release 98 / tyrefuse 87 (= all weak) / budget
  26 / store 2. The "other" bucket is the un-sub-classed
  names-r-somewhere class (sibling retains, gset rhs, drops, tag
  reads); the pin class's door (the sibling-retain breakers) is NOT
  re-decomposed here — the prototype re-flight below measures that
  class's yield DIRECTLY (what its law admits is what fires), which
  is the stronger evidence and the original campaign's own method.
- **TRANSFER probe (91fc264's admission, verbatim): 6 fns fire** —
  native15.greet, sliceelem.cats, strings.build, strings.build2 (the
  original four) PLUS generics.pair$i32,string and
  native93.make_adder (a Buf2 and an Fn2 shape the old corpus's law
  also admitted but never hit — the return-seat transfer shape
  SURVIVED S1.3 whole and grew by two fns).
- **WALKER-ROUTED census: 360 WalkStamp deaths in 75 fns**
  (tests_ir 241 / s13 62 / weak 57) — managed-element slice block
  deaths that left this pass's population entirely under S1.3.
- **SELECT-MOVED census: 14 projections, ALL tup, ZERO arr** — the
  SELECT law's corpus mass today is entirely tuple-ix; low_array_ix's
  SELECT seat (comptime index over managed elements) never fires
  because the corpus's array-element reads are runtime-indexed
  (a[i], a different arm) or all-scalar (sliceelem's []Pt). All 14
  sit in the S1.3 witness family (tuple_slice_cell 6, agg_release
  2+1, agg_witness 2+1, field_walker 2).

## THE PROTOTYPE RE-FLIGHTS (both cherry-picked CLEAN — the elide fn
## is byte-identical between both prototypes' parents and HEAD)

### RC_XFER_RET (91fc264) — population and yield both measured

Dump probe (admission-identical to the cut): 6 fns above. Re-flight
ON vs OFF over native15/sliceelem/strings/generics/native93 (+closures
control): cut-count delta +2 per fn = **+12 ops** (native15.greet
0→2, sliceelem.cats 4→6, strings.build 1→3, strings.build2 1→3,
generics.pair 0→2, native93.make_adder 0→2). **7/7 artifacts
exec-identical (stdout+rc)** — native15 rc=42, sliceelem/strings/
generics/native93 rc=0, closures rc=139 (a PRE-EXISTING standalone
exit crash, reproduced identically on the flags-off instrumented tree
and on both prototype states — the differential is the witness);
enums excluded (no artifact — the pre-existing isel refusal).
**battery_ir 11/11 and battery_native 36/36 GREEN under BOTH flag
states** (`cap 550 ./build/rho test libs/compiler/battery_{ir,native}.rho`
per state, gate leg 2b's form). VERDICT: **NO-GO UNCHANGED** — 12 ops
of 5,750 uncut releases (0.21%) and 8,128 ops (0.15%), the same
~0.2% the original record retired; two new fns do not move it off the
floor. The no-go's premise is REFRESHED, not overturned: S1.3's
return-seat retain-on-copy did NOT dissolve the return-x shape (the
tail read still retains a fresh d, the scope exit still drops the
anchor's +1, Ret(d) still hands the count to the caller).

### RC_PIN_ELIDE (8041099) — the same two fns, the same +2s

Re-flight ON vs OFF over 11 tests/ir fixtures + struct_lit_store (a
ByteBuf importer): **native97.deep 20→22 (+2)** and
**ByteBuf.to_string 2→4 (+2 per importing build)** — the original
record's exact two fns, exact yields; native60's zero-sum re-slice
reproduces as a zero cut-delta. **15/15 built artifacts
exec-identical (stdout+rc)**. **battery_ir 11/11 and battery_native
36/36 GREEN under BOTH flag states.** VERDICT: **NO-GO UNCHANGED** —
the pin class's yield is the same ~4 ops against a corpus population
that GREW 5,744→8,128; the 684/686 read-into-TRANSFER decomposition
cannot have shrunk into yield (the fires prove the admitted set is
still exactly the two borrow temps the original found). The
fn-local road stays exhausted; the interprocedural class (the wiped
build/rcpin-bank/REPORT.md spec) remains the only named road.

## THE NEUTRAL FLOOR (restated — the original numeric definition died
## with build/rc-bank)

The original campaigns' floor was banked in the wiped report; docs
quote only its verdicts ("far below the measured neutral floor",
~0.2% / ~0.05%). Derivation restated from the surviving numbers: the
paying workload is the SELF TREE's RT band (the compiler compiling
itself — session 93's profile: lower = 226 of 228s wall, the 2GiB
dual-test pair riding every uncut rc boundary call), so a class's
yield must be read BAND-RELATIVE, and the floor is the band share a
cut must clear before its complexity risk buys measurable wall-time.
The corpus is not the paying workload: a class measuring ~0.2% of
corpus ops extrapolates to ~0.05% of the band (the pin record's own
~42-of-~81k), and the transfer class's 12 ops are noise at every
scale. This re-measure keeps the bar and re-clears it: 12 ops (xfer)
and ~4 ops (pin) against the new band below.

## THE RT BAND (new world)

The instrumented self-compile of the whole compiler tree (wasmtime
hosting mod.wasm, request `build / libs/compiler/zz_selfcli.rho /
TARGET:native-mac-arm64`, the worktree's own single-flight seat) ran
the elide phase over the WHOLE tree — every RCD line lands before the
`native: reach (3211 fns)` line; the isel then refused the
instrumented tree's own driver frame ("the arg window's slot read is
past the imm12 reach") — the artifact is not needed for the band and
the refusal comes AFTER the population is complete.

- **Uncut RC ops over the self tree: 113,799** (Ref 95,677 / Buf2
  18,111 / Fn2 11 / Weak 0 — the compiler itself does not use weak
  views yet; the weak mass lives in stdlib/tests). The instrument's
  own fns carry 316 ops (0.28% self-inflation, bounded and stated);
  net ≈ 113.5k. COMPARISON CAVEAT against session 93's ~81k: that
  number counted EMITTED rc boundary calls (retain/sretain/release/
  rn_norm/srelease — the dual-test pair profile), this one counts IR
  Retain/Release ops pre-rewrite (a Ref retain rewrites to MORE than
  one boundary call); and the tree itself grew through S1.3 (new
  retain/release seats: per-cell fills, copy retains, per-lane
  captures) and W.weak. The band grew with the tree; the exact
  81k→113.8k ratio mixes all three causes and is not a like-for-like
  index.
- **Transfer probe at self-tree scale: 38 fns fire** (dump_arm,
  dump_escape, dump_node, wat_fn_id, targs_key, rd_tys_rho,
  def_op_diag, wasm_run_trace, ... the return-x shape is COMMON in
  the compiler itself — the corpus's 6 was a corpus-scale view).
  38 × 2 = 76 ops of 113,799 = **0.07%** — the transfer no-go holds
  at BOTH scales; at the paying workload's scale it is even smaller
  than the corpus ratio suggested.
- **WalkStamp census: 1,005 stamps in 551 fns** — the walker-routed
  block-death class is real in the paying workload too (the S1.3
  family's deaths ride the stamp, never this pass's population).
- **Select census: 6 (tup)** in the self tree — the compiler's own
  tuple projections are few (extract idioms dominate).

## Weak census cross-check (wasm road, read-only)

tools/watcensus.py over boot --emit-wat of all 13 weak fixtures
(module totals; the tool's own law: dual-path tail emission makes
static per-fn imbalance lawful, so module equality is not the
witness — single-path fns are): cycle 1/1, from_generic 1/1,
overwrite 2/2, read_arm 13/13 EXACTLY BALANCED; the rest carry
dual-path tails (e.g. keep_exit 18/55, none 8/15). Per-fn: e.g.
weak_linger's make_weak wretain=1 balanced in-fn. The wasm road emits
the wrc pairs the dump counts on the native road — two roads, one
counting law.

## Files

- collect.sh (corpus driver), histogram.py (aggregation), dump/*.err
  (153 per-fixture dumps), instrument.diff (the two-file
  instrumentation, consts at 0), histogram.txt (the table above),
  wat/ (13 .wat censuses), selftree-dump.err (the band run).
- The instrumentation never leaves /tmp/rcrm; the main tree's only
  touches this campaign are the two tags (refs, not files).
