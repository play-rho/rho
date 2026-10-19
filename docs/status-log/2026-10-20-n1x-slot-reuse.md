# Status log — 2026-10-20 …

**LIVE** — the newest sessions land here, newest entry first. Covers
the N1.x ring leg-2 root fix (the slot-reuse coloring) and its
follow-on work.

Session log of the rho roadmap: newest entry first. Cut at the
session-69/71 boundary out of
[2026-10-19-h4-tail.md](2026-10-19-h4-tail.md)
on 2026-10-20. The index is [docs/status-log.md](../status-log.md); the roadmap index
is [TODO.md](../../TODO.md).

---

### 2026-10-20 (session 72) — W.0.2.5 REGISTERED: two spec/emit pattern divergences found by the coverage sweep (string literal patterns, struct patterns)

- Session brief: review the uncommitted tree (none — clean at
  839606c), then continue per TODO.md with the 0.2.x line first.
  Start 05:12 CST, 10h mark 15:12. The ring re-flight
  (ring71b, launched 04:34, cap ~07:34) was IN THE AIR the whole
  time — the selfcli lock held by leg 2 makes rho-self unusable
  and build/rho (rho-self's runtime) un-rebuildable, so this cut
  is docs + wasm-road work only; the native verification of the
  coverage probe below rides the post-flight cuts.
- **THE COVERAGE SWEEP'S FIND** (the trigger for everything in
  this cut): session 71's scalar-top law split low_pat_lit into
  a DIRECT arm (top-level scalars — native82 pins it) and the
  ROW arm (slot read kept for enum payloads and tuple elements)
  — and the ROW arm had no native-road coverage at all, the
  bool/float payload literal classes had NO coverage on ANY road
  (the enum_lanes fixtures BIND, they never match literals), and
  the int payload family (094's shapes) had none beyond the wasm
  lane — the lenient-lane divergence class the scalar-top law
  itself retired. native83 (the row-context literal-pattern
  E2E: bool/float payload lits under mixed and i64-won lanes,
  computed float scrutinees, u8/i8/i16 payload widths with the
  grammar's no-sign literal law ridden by binder-arm value
  checks, tuple element lits, a second-slot literal with a
  guard, payload-lit or-alternatives) is WRITTEN and wasm-green
  (`row-lit ok`, exit 42, fmt-clean); its smoke legs (probe
  list + leg 3 + the mac lane) are staged; it lands with its
  native verification after the flight.
- **THE TWO SPEC/EMIT DIVERGENCES** (each probed to root through
  boot before registering): (1) STRING LITERAL PATTERNS — §7's
  literal class is `int | float | bool | string`, the
  exhaustiveness law names the string scrutinee class, both
  compilers parse + check the form, and both EMITS refuse
  (boot's `emit: string literal patterns ride B7.3`,
  emit_enum.c; the self lower's `rides H1.18 (strings)`
  backstop) — B7.3 and H1.18 both landed without the pattern
  arm, so both wave names are stale and no row owns it. (2)
  STRUCT PATTERNS — §7 specifies the class whole (fields,
  irrefutability, the struct-scrutinee exhaustiveness law),
  B2.2's parser and H1.8 slice 1's checker landed it, and both
  emits refuse (boot's `struct patterns ride a later wave`,
  emit_enum.c; the self lower's catch-all `rides a later
  slice`). The freeze-audit §7 bullet CLAIMED both classes
  "lands" citing lang/match + corpus/021 — neither fixture
  carries either form; the audit is corrected in the same
  commit, and the completions are registered as the W.0.2.5
  rows (docs/roadmap/phase-w-0-2-5.md): the emit finishing is
  closing the frozen law, not extending it.
- The refusal pin that lands WITH this registration:
  tests/diag/pat_string_lit_test.rho (the string-lit-pattern
  refusal, `// expect: string literal patterns` — the negative
  side had no pin either); it RETIRES in the W.0.2.5a commit.
  Verification: the diag suite 163/163 with it; both new files
  fmt-clean.

---

### 2026-10-20 (session 71) — THE SLOT-REUSE COLORING: the ring leg-2's root fix landed (the frame is the max simultaneous parked set, not the total)

- Session brief: review and land session 70's uncommitted tree,
  then continue per TODO.md — the live row is N1.x (the ring
  re-flight past the 32KB-frame ceiling). Start 00:26 CST, 10h
  mark 10:26.
- **Where the ring died** (session 69's detached flight, log
  /tmp/ring69.log): leg 1 green; leg 2 refused at
  `isel_arm64: zz_selfcli.rho: frame over the 32KB slot ceiling`
  — the child build's isel wanted 79,008 bytes of frame under
  the OLD total-count slot law (9,876 seats, one per distinct
  vreg ever parked, ~99% dead at any point). Session 70 cut the
  root fix overnight; this session reviewed, completed, and
  landed it (7a48313).
- **THE LAW**: every slot-granting walk — the slot-only rows,
  the spilled assigns, the call parks, the row-seat lanes —
  funnels into ONE need-set, and `slot_reuse_color` seats it by
  linear interval over the same expiry law linear_scan trusts
  (owner's end < next start frees; first-fit lowest index,
  deterministic; the min_end lower bound keeps the all-live fn
  off the O(slots) scan). **THE EDGE-HANDOFF LAW** rides with
  it: a slot-homed block param's seat is written by EVERY
  incoming edge's pm — a backedge writes it linearly after the
  param's own last use — so the param's effective interval spans
  all its block's edge positions (both directions; native7b's
  loop-carried corruption was the shape this guards).
- **The review's own finds, fixed before landing**: (1) the two
  honest-gate battery rows (H1a/R1) asserted refusal strings
  that predated the base-diagnostic — the asserts now pin the
  real strings; (2) `def_op_diag` still wore its TEMPORARY
  DEBUG comment — it is the permanent refusal diagnostic now
  (the fn, the vreg, its type, its defining op kind + seat);
  (3) `ir_ty_name`'s catch-all printed every compound variant
  as "ty" — EnumAs(n)/Buf2/Fn2/Weak name themselves now; (4)
  `mk_pressure_mod`'s pub (a leftover from a deleted mirror
  probe) reverted.
- **THE CALL-PARK ARGS HOIST** (the E2E's own find): native81's
  600-row format chain exhausted the interpreter budget in the
  isel's call-park walk — the args loop sat INSIDE the
  per-candidate vreg sweep (O(calls × cargs × nr)). Args park
  unconditionally, so their lanes take slot_needs directly, once
  per call; both isels' twins hoisted, byte-identical pins held
  (battery_native 123/123 before and after). Measured: the
  600-row build went from budget-exhaustion to ~361s. The
  remaining O(calls × nr) live-across sweep is REGISTERED as
  the N1.x named debt — the linear fix is an active-set sweep
  (interval bucketing + compaction), its own cut.
- **The measurements behind the resize decisions** (the bisect,
  100/300/600 rows × int/format shapes): 100-format 15s,
  300-format 119s (pre-hoist), 600-int 77s, 600-format 362s
  mac + 360s amd64 (post-hoist). The format shape carries the
  quad (string rows + parks multiply vregs per row); the int
  shape is linear-ish.
- Verification: battery_native 123/123 (twice — the polish pass
  and the hoist pass, the second proving byte-identity); fmt
  fixpoint applied (lib.rho reflowed 286 bytes); native81 E2E
  — 600 sequential format rows, each parked at its compare and
  reused by the next — execs rc=42 with `park81 ok` value
  checks on the mac host (arm64) AND docker linux/amd64; the
  smoke carries it on DEDICATED legs (its 361s build outruns
  the shared probe loop's 120s cap — cap 500, both arches,
  plus the mac lane's own leg).
---

### 2026-10-20 (session 71, the second cut) — THE SCALAR-TOP MATCH LAW: the ring's 10-20 leg-2 blocker (a slot_get over a non-row) retired at the lower

- **The flight's outcome** (01:22 → 03:39, 2h17m — under the 3h
  cap, PROGRESSING the whole way): leg 1 green; leg 2 died PAST
  the frame ceiling, deep in the child's own wasm backend —
  `isel_arm64: irgen.rho.gen_module_g: slot_get rides the row
  surface ... at base v1206 bool def=Cmp@b62i8 idx 0`. The base
  diagnostic this session made permanent named the file, the fn,
  the vreg, its type, and its defining op — the hunt was one
  read, not a debugger arc.
- **The root**: the lower's pattern-lit read (low_pat_lit)
  emitted `SlotGet(0, scrutinee, 0)` UNCONDITIONALLY — the lane
  read for an enum row, but a TOP-LEVEL literal pattern's
  scrutinee is a SCALAR by the checker's law (enums ride
  PatVariant, tuples ride PatTuple), and the child's own
  `match g.m.elems.len() > 0` (a Cmp-defined bool) was the
  first native consumer. The wasm lane's local.get satisfied
  the read silently — the divergence was always there, hidden
  by the lenient lane.
- **The law**: low_pat_lit's direct arm — the top-level scalar
  contexts (low_pattern's PatLit arm, low_pat_or's scalar
  alternatives) compare the scrutinee's own register; row
  contexts (tuple elements at their slot offsets, enum payload
  lits) keep the slot read. The IR now carries no slot op over
  a non-row anywhere the surface can build one; the honest
  gates stay whole (a hand-built scalar slot_get still refuses
  — H1a's pin holds).
- Verification: native82 — the full scalar family (bool both
  arms, int hit + wildcard, or-alternatives hit/miss, float
  FEq, u32) — execs rc=42 with value checks on docker amd64
  AND the mac host; battery seam 71 pins both-isel builds
  (124/124); the corpus rides the wasm road unchanged
  (372/372 — the semantics identical, the sv copy local just
  disappears from the bytes); the smoke carries the probe row
  + the mac lane (663b4a6).
- The ring re-flights at 04:34 (log /tmp/ring71b.log, marker
  /tmp/ring71b.done) — the second flight past a retired
  blocker in one session.
