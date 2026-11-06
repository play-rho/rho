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
