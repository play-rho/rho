# Status log — 2026-11-19 … the native close (live)

**LIVE** — session 187 and later land here, NEWEST ENTRY FIRST (the
index's law: new entries go just under the `---`, at the top of the
entry block). Sessions 177–186 moved verbatim to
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

### Session 189 (2026-11-24): W.R20 CUT 1 — THE GATE'S OWN RUNTIME, TIERED AND BATCHED (tools-only, the ring law held)

The freeze window's third session (02:52 →, ring healthy at PID
26139 through the night, park projection unchanged 10:40–12:40,
fuel cap 13:03); tree CLEAN on arrival, ZERO libs/std edits, no
boot rebuild — every landing below is tools/ + docs/ alone.

**The gate restructure (W.R20 cut 1)** — the registered row's
(a)–(d) mechanisms plus (e)'s verification, each piece
measured before it moved:

- **The leg registry + tiers**: every leg became a function under
  a registry with its tier (0 everyday / 1 pre-commit / 2
  release, cumulative; targets.md §2–§5 owns the cells). A leg
  above the tier prints `SKIP (tier N) — <desc>`; the reason is
  honest under `RHO_GATE_ONLY` too (not-selected says so — a
  tier-0 leg must not print "SKIP (tier 0)", the display defect
  the first flight caught). `RHO_GATE_LIST=1` mirrors the plan;
  `RHO_GATE_ONLY` is the iteration affordance (never a CI
  answer). Duplicate ids died: the second 2j/2k/2m (CLI goldens,
  LSP, cross-matrix) became 2jc/2kl/2mx; the seat legs keep
  their historical names.
- **The ring guard on leg 1**: a live ring flight (the script or
  its interpreter) refuses the rebuild mid-flight — the
  session-186 law made structural. PROVEN LIVE on its first day:
  an unguarded full-gate launch (a tracing mistake, gate with no
  ONLY) died at leg 1 with the refusal; build/rho untouched
  (mtime preserved), the ring child never at risk.
- **Build once (a)**: the nine sandbox legs (2i–2q) shared one
  self-module build (measured 1.8s boot-native; the old nine
  independent builds were never the wall cost — the honest
  number, recorded). The nine-run verdict: 97s under a resident
  ring flight, waves of four, the two monster fixtures
  (native96/97, ~42s and ~94s) the whole cost — the seven small
  fixtures answer in ~1s each.
- **The batch driver (b, I6's first half)**: leg 2e's
  per-file double process (a measured 2.1s parse-and-link floor
  per invocation — ck-warm, so the floor is parse+link, not
  check — ~12.5 min over the 178-file tree) became one
  interpreter process per 45-file chunk, four lanes; the whole
  per-file fixpoint law (parse, print, re-parse, print,
  byte-compare) rides `driver.fmt_file` IN-PROCESS — a second
  process adds nothing to a deterministic parser. Fuel measured:
  the whole tree fits ONE 2^36 budget (a single-process
  178/178 green proved it before the chunking). Verdict: 44s,
  178/178 at the fixpoint, the count check (chunk summaries ==
  manifest) green.
- **The budget benches (b0)**: `tools/bench_gate.sh` + the
  baseline beside it (never inline — phase-perf §2's law):
  nbody 29.2ms → budget 45, json 58.5ms → 90, x1.5 headroom,
  recorded UNDER the ring's load (conservative ceilings; the
  release cut re-measures with the full four-column line).
- **(e) verified already true**: `make clean` preserves build/ck
  (the Makefile's own store law) and the interpreted legs ride
  it warm; the ring's cold consult was the five fixes moving
  sources — the cache working, not failing.

**Tested green this session** (each through the new runner):
14/9/9c/7 (statics), 2jc (15 golden rows), 2kl (LSP), b0
(benches under budget), the sandbox group (9 legs, 97s), 2e
(44s, 178/178). `sh -n` clean; the docs' gate sections
(development.md's table, getting-started's one-liner) updated
to the tier law.

**Owed on the row**: the first free-machine tier-0 wall
measurement (the post-park full gate; the ten-minute budget is
the row's acceptance, not a claim), I6's remaining halves (leg
4's boot-side batch verb, 2d's request-channel fanout — CLI
surfaces, post-park), THE RENAME (28-file tools sweep + the
CLI refusal text in both compilers, atomic, post-park).

**The D1 instrument (W.R19's measurement, landed early because
it is tools-only)**: `tools/fmt_behavior.sh` — run(f) vs
run(fmt(f)) over the runnable suites, stdout + exit, self-
relative (the fixture's own run is the oracle; same-dir
.fmtbeh.rho copies so module resolution matches). Census at
registration: **307/307 preserved** (corpus 46, lang 194, print
6, eq 7, params 6, std 48; zero refusal rows in these classes),
wired as the tier-1 gate leg fb — green at registration, the
red-pin law satisfied. The flight also PROVED A1 at the exact
seat: `for i in 0..=4` formats to `for i in 0..4` (the loop
drops 5→4 iterations; probed with n-counters, closed s=10 n=5
vs open s=6 n=4), and the slice/match arms rewrite to
`1..3 + 1usize` / `__rng<N>` forms (B1's rewrites, visible in
the same output). ONE NEW FIND registered for the A1 landing:
the witness fixture range_closed_test.rho's own negative oracle
is exit-masked — its cancelling main `(s-10)+(len-3)+(len-3)+hit`
returns 0 on BOTH roads (the usize underflow path), so the
fixture cannot witness the defect it was written for; the A1
landing repairs the oracle (print the sum / pin a nonzero exit)
in the same commit as the printer fix.

**The D2 instrument + the census**: `tools/fmt_compare.sh` —
the direct boot-vs-self printer comparison formatting.md §1
says the gate lacks (the self side batched through the same
chunked-driver shape; a first flight had every chunk's outputs
named from 0 — the global-index lookup missed 133 files; the
base-offset fix rode the same landing). Census:
**177/178 identical; the one disagreement is A2 itself** — the
self printer drops the impl `where` clauses in
std/collections/lib.rho (3 sites: the Eq/Hash/Show impls). A1
cannot appear in a printer-vs-printer compare BY CONSTRUCTION
(both printers drop `closed`, so they agree on the wrong
bytes); the division of labor is now measured: D1 owns
semantics, D2 owns printer agreement, leg 4 tier B owns
boot-vs-file. The strict form joins the gate at A2's landing.

**Housekeeping**: four orphaned wasmtime probe processes from
2026-11-13 were found still resident — three sleeping, one
SPINNING A FULL CORE for 10.5 days (/tmp/sw.wasm, the capped-
wrapper orphan law's residue; the ulc find-a pin itself lives
in the docs, not the processes). Killed; a core recovered for
the ring's remaining flight.

**The wall-clock census (every leg measured through the new
runner, ring resident, machine otherwise as loaded as the
measurement says)**: 1 ~90s (make clean+make), 2 12s, 2c 16s,
2r 19s, 3 1s, 4 3s, 5 6s, 6 25s (the wasmtime corpus + spawn
legs), 6b/6c/9/9b/9c <1s, 7 1s, 8 14s, 14 3s, 2e 44s (batched),
2f 7s, 2g 97s, 2h 33s, 2jc/2kl ~2s, b0 1s, the sandbox group
97s (tier 0) / ~176s (tier 1, exec oracles on). The restructure's
honesty holds: the old 39m38s was the SEQUENTIAL stack — 2e's
12.5 min, the smokes, the parities, the batteries — not the
native legs. Two flights went red for machine reasons, both
diagnosed to closure: ns died at its own 900s cap at its LAST
fixture (measured >15 min under load → re-tiered to 2 with cap
1800 — it is docker-exec release verification, never an
everyday leg historically); leg 6's spawn rows timed out two
futex fixtures' SELF builds under load-16 (the retry, alone,
answers 16/16 clean — load-induced, the futex family's standing
caveat remains the registered mac-wake pin alone). The hardening
flights also caught: RHO_GATE_ONLY with a typo answered GREEN
selecting nothing (now refused by name), and a bench that does
not run would have timed as a fast one (the smoke-run gate).

**The tier-1 verification closed whole** (every leg through the
new runner, ring resident): 2d 390s, 10 31s, 11 14s, 12 9s,
13 26s, 17 3s, fb 12s — all green. The fb measurement moved it
to TIER 0 (12s against a ten-minute budget; the everyday gate
now guards every fmt change's behavior). The old gate's
slowness legend dies here: the parities are seconds, the
corpus legs are seconds — the 39m38s was 2e + the smokes +
the sequential stack. Unmeasured by law: 2b (the batteries'
memory law keeps them off a loaded machine) and the parked-
child family (nothing parked yet — the flight is the park).

**The panic-table census** (the negative-coverage review the
window's directive owes): 8 of the catalog's 10 rows carry
fixtures (bounds 7, div-zero 3, eq-cycle 4, hash-cycle 3, the
singles for OOM/stack-overflow/unwrap/separator); the two
holes are explained, not lost — `index out of range` is the
conversion-seat panic lawed yesterday and rides W.R19 C1's
registered fixture migration, and `spawn refused by host` is
the by-design backstop (the capability const prunes the path
at compile time; only a refusing threads host can reach it).

**The tier-2 smoke half verified**: 2mx (the dylib + dlnx
cross-matrix) green in 114s through the new runner — every
lane including the docker ELF roads and the mac system-dylib
row. Pre-park verification now stands complete for everything
runnable: tier 0 whole (2b and the rebuild excepted by their
own laws), tier 1 whole, 2mx; ns re-measures on a free machine
(its >900s was a load-16 victim at the last fixture); the
15/15b/16 family waits for the park by definition.

**The integration proof**: one contiguous tier-1 flight —
every runnable leg together, the sandbox group concurrent, the
selfcli-locked legs sequential — **GATE GREEN, 38 legs, 768s**
(2d alone 446s, the rest ~5.4 min; no interference between the
wave group and the locked legs, the report clean end to end).
The pre-park window's deliverable stands: the tier system is
not a sketch — it is the verified everyday (tier 0, ~5 min +
2b pending its measurement) and pre-commit (tier 1, 12.8 min)
gate of record.

**The tier-0 number**: the everyday gate minus the rebuild (the
ring law) and 2b (the memory law) answers **GATE GREEN in
176s** — with leg 1's ~90s rebuild the everyday gate rides
~4.5 minutes plus whatever 2b measures on the free machine; the
ten-minute budget has room for 2b up to five minutes and the
row's acceptance is on track.

Ring still healthy at the docs cut; the release verification
on the park is untouched by this session.

### Session 188 (2026-11-23): THE LABEL-VS-HEADING MATRIX BECOMES A TOOL, THE ULC SURFACE RFC LANDS — the freeze window's docs-first day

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

**The ulc surface RFC** (the code rows' design, docs-first per
the row's own law — de-risking the post-0.4.0 window):
`docs/design/ulc-surface.md` settles what the profile's sketch
left open. The headline decisions: `Task[T]` is generic —
results ride the join through the +1-move carrier (no new rc
traffic); a panicked task surfaces AT the join seat (the death
prints its own chain, the join panics `task: joined a panicked
task` — rho has no catch, so the ask-site is where the bug
must surface, and the runner continues past both shapes); the
per-task stack extends the panic catalog's OWN defined
stack-overflow law (the context block carries the limit word,
the switch publishes it to the thread window, the runtime's
existing check reads it — one law, no new convention); the
runner's exit is structured (main's return joins live tasks in
spawn order — no daemon class, nothing stranded); the §27-2
blocking seats + thread_spawn/thread_join refuse at BUILD by
call-graph reach from the marked task body (the capability
interlock's shape); the single-runner seats are lock-free
(`Mailbox[T]` on plain words with the all-parked defined panic
— the deadlock class becomes progress-or-panic, never a hang);
the symbol-space §9 rows enumerate every name (no keyword
burned; the never-list gains "preemptive scheduling is never");
and §27-9's wording makes single-runner ulc canary-eligible
WITHOUT the concurrent marker — the scheduler decision's own
gift to the evidence line, now spec-shaped. Every factual claim
was verified against the tree before landing (the panic
catalog's stack text at spec.md:296-307, §27-2's citation,
the never-list's freedom from the task family,
Channel's send/recv/close signatures at std/sync/lib.rho).

The status-log soft-cap cut rode this session's commits
(sessions 177–186 moved verbatim to their own archive at the
1,010-line crossing, slice-reconstruction-proved; the index and
the live header updated in the same commit).

**The second coverage leg** — the std families the first leg
did not reach, audited whole: regex/json/utf8. The verdict
mirrors the first leg's: dense and disciplined (the 16-refusal
compile catalog, the leftmost-longest/capture/iteration laws,
surrogate pairs and every unpaired shape, the 2^53 edge, the
U+FFFD replacement law). One method note: the audit first
mis-called `is_match` as uncovered (imported, apparently
uncalled) — re-verification found it exercised inside the
nomatch helper; every registered gap below was grepped
suite-wide before registration. The residual (all fixture
additions, post-park, they move the superdiff count): regex's
O(n·m) claim unpinned at pathological scale (no robust-family
row, no props round), the empty pattern and the embedded NUL,
json's 1e309-class overflow answer and the deep-nesting
recursion edge. Plus the mechanical negative-coverage sweep:
386 fixtures carry refusal/panic pins; of the 307 positive-only
fixtures, the std family's majority assert SEMANTIC negatives
through out: pins (json's bad1-4=false rows, the io/fs
none/false rows) — and the four true no-negative-arm files
(generic_show, map_vec_key, rand, vec_growth_struct) test pure
computation with no refusal path to pin. No systemic hole. The
onboarding surface verified green on the current tree: all
three examples (browser-counter, native-tools/rhowc,
wasi-handler/number_lines) pass `rho check` clean.

**The modernization-backlog census** (the refactor-priority
question, answered by measurement, read-only): wave A's
if-let/init-shorthand landed after most of the tree was
written — the census counts **694 strict two-arm matches with
an empty `Option.None => {}` arm** (of 825 raw; the arm scan
is payload-aware — the first draft's regex missed
`Some(t) =>` payload arms entirely and reported zero of 825,
the debug row: compute the count with the tool, never by
eye), **55 empty-Err arms** (the let-else class, each message
a per-site judgment), **25 init-shorthand sites** (the
std/wasm cluster the textbook). Registered as the post-park
window's modernization row under the wave's own consent
protocol (loop_audit + the batteries consent; a rewrite
proposes); no edit lands inside the freeze, the census
numbers are the baseline. The same census over
tests/: 17 two-arm if-let candidates, 5 init-shorthand sites
— the suite rode the waves closer than the compiler did; the
same post-park row owns them.

**The lang family closed** (the biggest positive-only bucket,
164 fixtures): 58 touch refusal-capable shapes, and the
division of labor holds — the runtime-panic twins live in
corpus/diag/ir (080_panic_index, 082_panic_div,
083_stack_overflow, diag/array_oob, the ir rows), while `as`
casts are SATURATING total functions by law (the float→int
family's saturation; no refusal path exists to pin). The
lang family's positive-only shape is by design; the audit's
family sweep closes with no new gap.

**The docs-honesty tail** (the sync.md repayment's own class,
swept across docs/design): interoperability.md carried three
stale OPEN markers — D2b cut 11's and D2c cut 3's "the linux
rows (the pending linux box)" and D2c cut 1's header/externs/
linux tail — all landed with D2-LNX (cuts 2-3b 2026-11-20,
cut 4 2026-11-21); each tail now records its closing cut.
sync.md's header still claimed "the RFC owns the OPEN rows
alone: the acceptance table's remaining seats" with every
item landed — reworded to the truth. The status-log archives'
OPEN markers are verbatim history (never touched); the
"pending linux box" rows in incremental.md and phase-n-native
belong to families (the `*at` live E2E, the ELF debug seat)
docker does not answer — left honest.

**The phase-file cut** (the same protocol law, the phase side):
phase-w-production.md rode the ~1,000-line line through the
0.4.0 window; the four CLOSED rows' full records (W.rm, 141
lines; W.weak, 92; W.paystamp, 81; W.ffi-native, 34 — the
contiguous 577–928 block) moved verbatim to
2026-11-08--11-21-w-prod-closed-rows.md, slice-proved
byte-identical; each row keeps its pointer; the intro's
archive list and the index updated in the same commit. The
file lands at 782 lines. The SAME CUT took phase-n-native.md
(1,240 → 911): its CLOSED subsections — N1.isl-lane,
N1.elf-exec with its three closed tail rows, 337 lines —
moved verbatim to 2026-10-31--11-05-n1-isl-elfexec-records.md,
slice-proved; the N1.x LIVE row body stays whole (it archives
when the row closes — the deeper restructure is the row's own
close-out work, not a mid-hold cut). The D3 guard green
through both.

**The matrix tool's third source**: `--docs` scans the LIVE
docs set (docs/ minus status-log/ — log entries are
point-in-time records) for file-prefixed spec citations: 180
found, 12 dangling (era numbering in the old phase files, the
inference-ladder family again, two file confusions, one
self-referential registration), all registered as
`docsdangling:` expectation rows; the harness grew to 10 rows
green. The re-point decision rides the post-park docs pass.

**release.sh reviewed read-only** (the park session's
de-risk): make clean preserves build/ring (the gate's own
registered cache law — release.sh's fresh-boot start cannot
destroy the parked child); the child-ships condition matches
the park protocol (`-s build/ring/zz_selfcli.mac-arm64` →
the CI-form leg + the rho-self artifact); `rho --version`
already prints 0.4.0 with the CLI goldens green — no version
bump owed. No blocker found; the park session executes
contingency branch 4 + `tools/release.sh 0.4.0` + the tag.

**The spec's internal cross-reference integrity, probed
whole**: every bare `§N-M` paragraph citation in spec/ resolves
(the nine constant forms — §22-6, §23-6, §24-7, §26-5, §27-2/
-3/-5 — are numbered-LIST positions inside their sections, all
present); the two `plan §0` refs name the production-plan
(cross-doc by intent); and syntax.md's `§28-1`/`§28-2` are
hyphen-notation spellings of type-system's 28.1/28.2 subheads
— a notation variance worth one line in the post-park docs
pass, not a defect. ZERO true danglers inside spec/.

**The tooling coverage census** (the audit question turned on
the tools themselves): 25+ tools carry no dedicated *_test
harness — and the set decomposes into the evidence-instrument
class (gate.sh, the smoke family, the ring, superdiff's kin,
the probes): their test IS the golden comparison every run
performs, the repo's own law for verification instruments; the
wrapper/utility class that needs self-tests (cap.sh, the
selfcli harnesses, and now spec_cov) HAS them. No gap
registered — the census is the record.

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

(The sessions below 187 — the 2026-11-21 D2 tail through the
2026-11-23 ring hold, 177–186 — moved verbatim to
[2026-11-21--11-23-s177-186-release-hold-d2-tail.md](2026-11-21--11-23-s177-186-release-hold-d2-tail.md)
at the 2026-11-23 soft-cap cut, session 188's landing crossing
the ~1,000-line protocol boundary.)
