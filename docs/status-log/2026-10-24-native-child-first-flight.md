# Status log — 2026-11-19 … the native close (live)

**LIVE** — session 190 and later land here, NEWEST ENTRY FIRST (the
index's law: new entries go just under the `---`, at the top of the
entry block). Sessions 187–189 moved verbatim to
[2026-11-23--11-24-s187-189-wr20-gate-runtime.md](2026-11-23--11-24-s187-189-wr20-gate-runtime.md)
at the 2026-11-25 soft-cap cut (the session-189 boundary cut, that
session's own tail registered as the successor's first housekeeping).
Sessions 177–186 moved verbatim to
[2026-11-21--11-23-s177-186-release-hold-d2-tail.md](2026-11-21--11-23-s177-186-release-hold-d2-tail.md)
at the 2026-11-23 soft-cap cut (session 188's landing crossed the
~1,000-line protocol boundary). Sessions 173–175 moved verbatim to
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

### Session 191 (2026-11-25, from 23:48): W.R21 — THE PANIC CATALOG BECOMES A CHECKED FACT (one commit: the tool, the battery, the leg, the catalogs, the anchors)

Arrived to a CLEAN tree (session 190 committed its nineteen whole)
and the ring flight healthy at PID 26139 — the session-186 law
obeyed whole: ZERO libs/std edits, no boot rebuild, no writes to
the ring's own seats; the day's surface is tools/, docs/, spec/,
and tests/ only.

The row landed in ONE commit, as its own law demands:
`tools/panic_cov.py` (the extraction exact — emit_panic's
definition skipped by the brace-after-paren shape, boot's internal
C `panic()` excluded as the toolchain defect class it is, the
prelude's two `expect(msg)` sites allowlisted with reasons, the
host stops verified by literal search over boot/src so a renamed
message cannot keep its row green silently); the 12-row
`tools/panic_cov_test.sh` (mini-tree mutations under cap.sh —
code-only, doc-only, stale allowlists both ways, drift,
unanchored, host-anchor loss, the exclusion law, determinism);
gate leg `pc` (tier 0, sub-second); and the catalogs aligned.

The first real-tree flight found MORE than the registered backlog,
exactly as the row promised:
- BOTH catalogs said COMPLETE while `the separator is empty` lived
  only in the docs page — spec §3 never gained the row when the
  docs page did; the drift check caught it in the first run.
- The eight code-only messages: five carried real pins already
  (span, channel-capacity, spawn-slot-table's law, the corpus
  cycle rows), three gained small fresh fixtures (`assertion
  failed`, `assert_eq failed`, `the pattern is empty` — all four
  new fixture files green 1/1 under the ordinary suite).
- The four unanchored rows gained their anchor rows (out of
  memory and the spawn pair as honest mechanism anchors, eq/hash
  cycle to their corpus pins).
- THE SHARP FIND — `remainder by zero`: boot's UNSIGNED remainder
  guard (emit_divmod_uns) names the panic with its own message
  while the signed seats, the comptime fold, and the self native
  road all say `division by zero`; the catalogs' single `/0, %0`
  row misdescribed the boot roads. The row split truthfully in
  both catalogs, `lang/rem_zero_test.rho` pins the boot side
  (1/1 green), and the unification rides A11's landing — its
  cell carries the parity sentence now.

The housekeeping row of the successor list ran first: the live
log CUT at the session-189 boundary (sessions 187–189 verbatim to
[2026-11-23--11-24-s187-189-wr20-gate-runtime.md](2026-11-23--11-24-s187-189-wr20-gate-runtime.md),
586 lines; live 387) — its own commit (9a048d5), the D3 guard
green after it.

Evidence: `RHO_GATE_ONLY=pc` GREEN (the report's twenty reachable
messages, twenty-one rows per catalog, twenty-one anchored, every
check none, verdict ok); the battery 12/12; leg 14 GREEN on the
cut tree; the registry's aggregate line intact (46 legs, tier
buckets sum). The W.R19 surface itself untouched — A2 and the
heals still owe their post-park libs/ window.

Cut 2 landed in the same session, minutes later: scan set (d) —
the self compiler's own trap minters, read-only over libs/ (the
ring law holds: no source edits, the tool only reads). The census
is exact — 16 boot + 8 self-minted + 4 host, twenty-two reachable
messages; six self minters are catalogued rows already (division,
both bounds, make count negative, both thread rows), and TWO are
reachable only through a compiler defect (`match: unreachable
fallthrough` — the exhaustiveness backstop; `proc: exit never
returns` — the dead tail after k.exit): their INTERNAL_TRAP_ALLOW
entries say that out loud and retire if either ever becomes a real
row. The shape table now splits definitions from calls per class
(the rho `->` signature versus the C body brace), the message slot
is one argument (a bare literal is the message; a computed slot
yields its literals — the ternary arms), and IR readers
(`Term.Trap(msg) =>`) never register. The battery is 15 rows; the
wasm backend joins set (d) at A11's heal.

Two verifier rows followed, then the sweep: the runtime division
seats' boot-road matrix completed (`div_zero_signed_test.rho` —
all four zero-divisor cells carry green anchors now, the
self-road matrix stays A11's), and the checker's comptime
panic-text surface was censused and found COMPLETE — `.sval`
mints exactly `index out of bounds` (the registered pending-C1
row) plus a diag template, so a scan set (e) would guard one
already-covered message and earns its absence honestly. The
session's own verification, chunked under the 60-second cap:
lang 201 + diag 304 + std 49 + corpus 46 + modsys 20 + the small
dirs 32 + threads 9 = 661 fixtures green; the instrument
batteries (fb 15, spec_cov 10, shadow-lint 4, cap 5, the selfcli
pair 2+3) green; tier-0 gate chunks (4,7,9,9c,2h,fb,b0 then 2e at
47s then 2i at 43s) green; the fmt_compare census re-run holds its
registered state (177/178, A2's three where-sites); tier-1 and
tier-2 plan shapes sum whole at 46 legs. The sandbox monster
legs (2j-2q, 2jc, 2kl) exceed the 60-second per-command cap under
the resident ring — their standing green is session 190's
exercise on this same vintage, and the post-park full tier-0
remains the row's acceptance.

### Session 190 (2026-11-24, from 18:15): W.R20 CUT 2 — THE SKIPPED-LEG AGGREGATE; THE A9 DOCS PASS COMMITTED (tools + docs only, the ring law holds)

The freeze window's fourth session opens with the ring STILL
flying (PID 26139, 19:03 Nov 23 relaunch, ~23h CPU at the cut,
still 99% — the 13:03 fuel projection has been passed and the
flight outlived it; no artifact yet, so the release stays armed
and every standing law with it: no libs/std, no src/ CLI
surfaces, nothing that moves the vintage or the evidence counts).
Tree arrives with ONE uncommitted docs pass from the night cut.

- **The A9 docs pass committed (c6b142c)** — the night's working
  tree (defect A9 registered in TODO.md W.R19; the panic
  catalogs in `docs/panics.md` and `spec/spec.md` §3 split
  honestly into current vs pending-C1 rows; the syntax/type
  pending-state stamps; targets.md's registry split) reviewed
  and verified before landing: the A9 claim was RE-PROBED at the
  seat in all three forms the owed regression names —
  `a[0..=4294967295usize]` comptime, and runtime `a[0..=m]` /
  `a[..=m]` with m = usize max all print `len=0` and exit 0
  through the interpreter (the wraparound empty slice), while
  the sane `a[1..=2]` answers len=2 — the docs' measurements
  hold byte-for-byte.

- **W.R20 cut 2 (tools-only, mid-flight)**: the owed aggregate
  skipped-leg count. The gate's final report AND the
  `RHO_GATE_LIST=1` plan now end with one line —
  `legs: R/T green, S skipped (tier 1: x, tier 2: y, not
  selected: z)` — counted straight from the registry, not at
  runtime, so the parallel group's subshells cannot lose a
  count; the buckets read `skip_reason`'s own semantics (under
  `RHO_GATE_ONLY` every unselected leg is "not selected",
  exactly as its per-leg line prints). Verified mechanically
  against the RUN/SKIP column on all four plan shapes — tier 0
  (23/45 green, 17+5), tier 1 (40/45, the five tier-2 legs),
  tier 2 (45/45), `RHO_GATE_ONLY="7,14"` (2/45, 43 not
  selected) — plus one real gate run (4s wall, exit 0, the line
  in place). TODO.md W.R20 and targets.md §8 move the owed
  sentence to the landed record in the same commit.

- **The docs pass verified claim-by-claim, one gap found and
  fixed**: every behavior claim in the night's A9/C1/§23 docs
  pass was re-probed at the seat — computed array indexes legal
  via the frame-view lowering (typed and inferred, literal OOB
  still the compile error naming the bound on a typed array, the
  inferred list literal correctly a SLICE so its OOB panics at
  runtime), the panic catalog's named anchors all exist
  (`lang/make_negative*`, `diag/make_count_type`,
  `diag/make_neg_unfit`, `strops/slicing*`, `lang/array_*`,
  `lang/panic_test`, `lang/prelude_methods_test`,
  `std/text_panic_test`). The ONE gap: syntax.md §3 and
  type-system.md §9 presented the POSTFIX `T?` spelling as
  parsing today — probed, it does not (`i32?` fails at the
  lexer; the implemented spellings are `Option[T]` and the
  prefix `?T` sugar, and `?T` appears nowhere in the spec), and
  the pass's new "repeated suffixes" sentence extended the
  unstamped text. Fixed the docs-pass way: the law text kept
  verbatim, the W.R19 B2 pending stamp + the current-tree
  sentence added at both behavior-describing seats (the §3
  bullet and the §9 spelling law; the grammar line stays pure
  EBNF, the note sits in §3's prose above it). The spec_cov
  instrument and the structural guard re-run green after the
  edit.

- **The coverage audit's edge-seam sweep — five seats probed,
  three landed, ONE REAL DEFECT (A10) found and registered.**
  The probes ran every candidate through the interpreter first
  and the staged mirror second (the two-road law): `a[..]` /
  `s[..]` (both bounds omitted) is legal and had ZERO coverage —
  landed in `slice_lanes_test` (slice form, sum+length oracle)
  and `slicing_test` (string form, bound twice for independence);
  the empty-range law (`5..=4` and `0..0` iterate zero times,
  `0..=0` once) had no fixture — landed as `range_empty_test`
  with printed-count oracles (never a cancelling sum). Two
  candidates DISSOLVED against existing pins (the 64-bit shift
  mask is `int_form_edge`'s shl64x64/x65 + sar64x64; the i8/i16
  `MIN / -1` wraps are its divmin8/divmin16), and comptime-known
  `/0` proved the same seat `082_panic_div` already pins
  (exit 101). The FIFTH candidate — the i32 `MIN / -1` wrap, the
  one width where amd64's `idiv` hardware-traps — is green
  through boot (interpreter + wasm emission both wrap) and green
  on the self NATIVE mac-arm64 road, but the self WASM road
  escapes into a raw `i32.div_s` engine trap (`wasm trap:
  integer overflow`) — the `/0` arm IS guarded on that seat and
  `%` cannot trap (`rem_s`), so the gap is exactly the overflow
  arm. **Registered as W.R19 A10** with the full measured
  matrix; per the 0edd8ef law the row and the heal ride the
  next libs/ window together (the edit was checked out of the
  tree — no red row rides the release tree). Suite re-run whole:
  **671/671** through boot, out.txt refreshed (the one new
  fixture line + the count, byte-verified).

- **A10's matrix completed the same hour — the i64 half makes
  it a BOTH-compilers defect.** The immediate follow-up probe
  (`INT64_MIN / -1` through every seat) found the self native
  mac-arm64 road wrapping AND THE BOOT WASM EMISSION TRAPPING
  (`wasm trap: integer overflow`, exit 134 under wasmtime) —
  so the i64 overflow guard is missing in both compilers' wasm
  lowering, while i32's is missing only in self's (boot's i32
  wasm emission already wraps). Both interpreters wrap on both
  widths; every `/0` arm produces the defined panic everywhere.
  A10's TODO row now carries the full four-seat-by-two-width
  matrix; the heal shape is unchanged (the overflow arm beside
  each existing `/0` guard), the window unchanged.

- **The fb leg caught A1 LIVE on the audit's own new fixture —
  the loud witness.** The empty-range fixture's closed-single
  contrast row (`0..=0` iterating once) diverged under leg fb
  (`rc 0 -> 0`, stdout k=1 vs k=0): the printer rewrites the
  closed range as half-open (A1 itself), so run(f) and
  run(fmt(f)) disagree. The census's original witness
  (range_closed_test) had a self-cancelling oracle that masked
  exactly this; the new fixture's printed-count oracle makes it
  LOUD — 308/308 preserved on the re-run after the contrast row
  moved out. Per the discipline the closed-single row rides the
  A1 landing (the fixture's header names it — A1's repair
  restores it), and the two zero-iteration seats stay: closed
  empty (`5..=4`) and half-open empty (`0..0`) both run zero
  iterations BEFORE and AFTER A1 (the printed half-open `5..4`
  is empty too), verified on boot, the mirror, leg 4's
  fixpoint, and fb's 308/308. The cast/OOM trap-class seams
  closed clean in the same sweep: float→int saturation (i32 and
  i64 targets, NaN→0, both wasm roads) and the allocator
  growth failure (the defined `out of memory` panic, both
  roads) are properly guarded — the law rows held.

- **The hold's integrity re-verified over the moved tree** (the
  session-187 practice): tier-1 spot run — tokparity 328/328,
  astparity **333/333** (the +1 is range_empty joining the
  corpus), fuzzleg 506/506, typarity 230/230, all exit 0 under
  the resident ring flight; the tier-0 fmt legs 308/308
  preserved (fb) and leg 4's fixpoint green over the edited
  fixtures. The `?T` prefix claim behind the B2 stamp was also
  verified on BOTH compilers (params, returns, let annotations
  through the staged mirror — "some 7" byte-identical), so the
  stamp's current-tree sentence is exact. The suite's own
  re-run stayed 671/671 with tests/out.txt byte-identical.

- **THE FLIGHT'S PROJECTION CORRECTED BY MEASUREMENT — the park
  is NOT today.** The standing projection (park 10:40–12:40,
  fuel ceiling 13:03 Nov 24) is dead: the orphan outlived both
  by hours. The fuel seat read LIVE through lldb (attach, frame
  0 = `step`, **x19 is the Exe base** — its own `ldp x8, x9,
  [x19, #0x60]` names the VStack at +0x60 = 96; fuel rides
  +0x7a0080 = 120 + 3904×2048 + 8, the Frame array's end plus
  nframes' pad; nframes read 13, deep in the compile — the
  recipe for whoever needs the next reading): fuel remaining
  39.067e12 of 2^46 = 70.369e12 — **44.5% consumed in 23.6h**,
  two samples ~5.6e9 apart riding the known burn
  (~360M/s, the dead flight's own rate — the interpreter's
  phase-stable law). Arithmetic: the ceiling is ~30h away, the
  park lands **late Nov 25 → early Nov 26**, NOT inside this
  session. The contingency's branch-2 (mv the artifact +
  `native_ring.sh --skip-child`) stands ready; release.sh is
  reviewed ready (VER-arg generic, the parked-child leg + the
  wasm determinism rebuild + SHA256SUMS all in place). Until
  then: the no-touch laws hold, and the ring watch is
  rate-verified rather than assumed.

- **A10's boot half: ROOT CAUSE to the line — a C typedef
  shadowing defect, not a missing guard.** The follow-the-seat
  pass (read-only, no rebuild) started from boot's guarded
  `emit_divmod` — which SHOULD wrap both widths — and ended at
  a silent parse flip: the function names its parameter
  `bool i64`, shadowing `rho.h:23`'s `typedef int64_t i64`, so
  both `-1` guard consts (`boot/src/emit.c:450,455`) compile as
  `(i64_var - 1)` — SUBTRACTION, not a cast. For the i64 lane
  that is `1 - 1 = 0`: the emitted guard re-checks `rhs == 0`
  (already panicked above) and its wrap arm multiplies by 0 —
  for `rhs == -1` neither if fires and the raw `i64.div_s`
  escapes. The i32 lane survives by pure coincidence: there
  `i64_var - 1` is `0 - 1 = all-ones`, the writer's
  `(i64)(i32)(u32)` truncation lands `-1`, the guard works —
  which is why every i32 probe wrapped while every i64 probe
  trapped. Proven, not guessed: the emitted module's guard
  bytes show `i64.const 0` where `-1` belongs; the fresh
  `-O2` compile of the unchanged source is byte-identical to
  the running `emit.o`; a standalone repro of the expression
  (typedef restored) prints the correct `-1`; and the
  disassembly's `csel x28, xzr, x8, eq` names the flipped arm.
  `-Wall -Wextra -Werror` are clean — shadow detection needs
  `-Wshadow`, which the tree does not carry. The two other
  shadowing locals (`bin_wop`, `emit_divmod_uns`) never use
  `(i64)` casts and are unaffected; the tree-wide sweep for
  shadowed typedef casts found nothing else. A10's TODO row
  now carries the mechanism, the exact lines, and the heal
  shape (rename the three shadowing locals, or cast
  `int64_t` explicitly; the self-side overflow arm beside its
  runtime `/0` check — the fold pass already refuses to fold
  `MIN / -1` at `passes_fold.rho:117-120`, deferring to
  exactly that arm). The heal + the divmin fixture rows stay
  queued for the libs/ window.

- **The A10 class becomes an instrument**: `tools/c_shadow_lint.py`
  (+ its 4-control test) walks every boot function body,
  collects the file-visible typedef names, and flags
  (a) locals/params whose NAME shadows a typedef and (b) every
  `(name)` use inside such a scope — the site where the cast
  silently became an expression. Its first draft learned the
  two classic lint lessons live: a COMMENT crossing the
  typedef regex's `[^;{}]` window (`check_reprc.c:86`'s
  "typedef rides it) … return false;") manufactured 126 phantom
  `false` shadows — comments and strings are now masked before
  analysis (newlines preserved, line numbers exact); and the
  default roots were wrong (typedefs live in `boot/include`,
  not under `boot/src`) — one typedef collected, clean lies.
  Fixed and pinned by four controls: clean.c rc 0, the
  synthetic A10 shape rc 1 with the cast line named, the
  comment trap silent, and the LIVE tree flagged at exactly
  `emit.c:450/455` — A10 is the class's only live instance.
  The gate leg (`shdw`) rides the heal commit: the lint is
  red on the tree until the locals rename, and no red leg
  rides the release tree.

- **A11 registered — the self wasm road has NO runtime division
  guard at all.** The seat-reading for the self-side A10 heal
  kept failing to find the `/0` check beside the raw
  `irgen_base.rho` DivS seat, and the probe explained why: the
  self's `division by zero` panic is COMPTIME ONLY — the fold
  pass rewrites constant zero divisors into
  `Term.Trap("division by zero")` (`passes_fold.rho:407-417`),
  so corpus 082 (constant operands) folds and passes everywhere
  while a RUNTIME divisor (heap-loaded, unfoldable) reaches the
  raw `i32.div_s`. Measured through the staged mirror with
  exactly that shape: boot interpreter panics (defined),
  boot wasm panics (emit_divmod's /0 arm),
  **self NATIVE mac-arm64 panics — the native backend's own
  guard, N1.d1 backtrace and all** — and self wasm escapes into
  `wasm trap: integer divide by zero`. Registered as A11 with
  the full matrix: the heal is one guarded lowering across the
  wasm backend's four div/rem seats (the native backend is the
  template), A10's `MIN / -1` arm lands in the same function;
  the fixture rows grow a runtime-divisor twin of 082 that does
  NOT fold. Same libs/ window, same no-red-row law.

- **range_empty_test joins the differential floor** (the 62nd
  row): the empty-range seats are exactly the floor's class —
  two compilers, one lowering (the A5 for-head guard), the
  printed-count oracle making any divergence loud. Verified
  through the floor's own runner first (`diffself.sh` over a
  one-row manifest: green, 1/1 agree, boot rc == self rc == 0,
  stdout identical — the first invocation's garbage output was
  the harness's own fault, the fixture path passed where the
  floor manifest belongs; the tool's contract is manifest-only,
  now recorded here). The divmin32/64 and runtime-/0 rows will
  join at the heal window — before the heal they are DESIGNED
  divergences, and the floor may not carry a red row. Also
  probed clean in the same sweep, both compilers
  byte-identical: INT32_MIN/INT64_MIN printing (the classic
  negate-then-digit overflow), -0.0 / 1e300 / inf / nan
  formatting, unicode + empty strings, and the runtime
  out-of-bounds panic (a heap-loaded index) — the bounds
  guards exist on BOTH wasm roads, unlike the division seats.

- **The full tier-1 gate exercise: GREEN whole** — 39/45 legs,
  1570s wall (26 min), exit 0, under the resident ring flight;
  the six skips are the five tier-2 legs (2mx/15/15b/16/ns —
  docker twins and the parked-child family the flight has not
  parked yet) plus leg 1 (the ring guard correctly refusing the
  rebuild over the orphan). This is targets.md §8's own
  "cumulative higher-tier runs exercise the skips" practice,
  now proven for tier 1 on this tree; the aggregate line rode
  the report (`legs: 39/45 green, 6 skipped (… not selected:
  6)` — cut 2's line in its first real service). Every leg that
  touches what this session moved ran green: 2d re-hosted the
  floor (391s, pre-addition), the batteries (2b, 723s), the
  sandbox group, the parities, the fuzz leg, fb 308/308, and
  the budget benches.

- **The tier-2 exercise minus the parked-child family: GREEN** —
  `ns` (the ELF demo smoke) exit 0 whole through its writer,
  seat, and D2-LNX families (docker-backed, both ELF roads,
  under the ring's load), and `2mx` (the dylib + dlnx smokes)
  exit 0 in 245s — the mac dylib road's dlopen row AND the
  Rust-binding twin's `#[link] extern "C"` include! row among
  them. With tier 1's 39/45 earlier, every registered leg this
  tree can run without a parked child has now flown green
  TODAY; what remains for the release cut's own full-gate run
  is exactly the parked-child family (15/15b/16) — the ring
  parks it. The W.R19 order line now carries A10/A11 with
  their window's riders (d971907); the fuel ledger's second
  reading holds the projection (55.2% remaining at 24.2h,
  average 364M/s, park ≈ Nov 26 ~00:45 CST).

- **The D2 instrument's registered state holds exactly**: the
  fmt_compare re-run over the moved tree answers 177/178
  identical, 1 differ — the disagreement set is still A2's
  three impl-`where` sites in `std/collections/lib.rho`
  (the strict form's waiting room, byte for byte as
  registered). No drift, nothing new to explain at the
  release cut. The artifact watch is armed (polls for the
  parked child or the interpreter's exit every five minutes —
  an early exit fires the contingency's matching branch
  instead of a silent surprise).

- **The panic catalog's audit closes whole.** The last
  unprobed row — stack overflow — is specified with its own
  convention (`docs/panics.md`: external wasm engines surface
  the event as the native call-stack-exhausted trap; the
  differential harness compares the event CLASS for this one
  panic, not the exit code), and both wasm roads were probed
  to exactly that class — `wasm trap: call stack exhausted`,
  never a raw `unreachable` (the safe subset's own law) —
  while the interpreter's depth cap answers the defined panic.
  With that, every row of the panic catalog has been verified
  against all four roads this session or its gap registered:
  index/slice out of bounds (panics, both wasm roads, runtime
  divisor loaded from the heap), division by zero (A10/A11 —
  the two registered gaps, seats and heals named), out of
  memory (the defined panic, both roads), make count negative
  (the anchors exist, C1 pending), unwrap/separator rows
  (anchored), stack overflow (the convention, verified). The
  catalog is honest end to end.

The session's tally at the close of this entry: 18 commits —
the A9 docs pass (verified before landing), W.R20 cut 2, the
B2 spec-honesty stamps, three audit seats + the A1 loud
witness, A10 found/root-caused/registered with its class
instrument, A11 registered, the floor's 62nd row, the tier-1
(39/45) and tier-2 (ns + 2mx) exercises green, the
projection corrected by measurement, and the evidence set
re-verified green throughout. The mid-flight queue is empty:
every remaining registered item waits on the park (measured
Nov 26 ~00:45 CST) or its libs/ window, the artifact watch is
armed, and the live log sits at ~930 lines — the ~1,000 cut
(session-189 boundary) is the successor's first housekeeping.
