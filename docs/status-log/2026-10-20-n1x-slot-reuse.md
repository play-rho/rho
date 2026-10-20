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

### 2026-10-20 (session 73) — W.0.2.5 LANDED WHOLE: string-literal + struct patterns emit on both roads; the ring re-flight's cap outcome

- Session brief: review the uncommitted tree (session 72's
  staged W.0.2.5 boot-side emit + fixtures), complete and land
  it, then continue per TODO.md. Start 07:18 CST, 10h mark
  17:18. The ring re-flight (ring71b) was STILL IN THE AIR at
  review time — the no-rho-self/no-gate/no-compiler-edit
  constraints held until it landed.
- **The ring re-flight's outcome** (04:34 → 07:34, killed by
  its own 3h cap): leg 1 green; leg 2 (the native child — the
  self compiler compiling itself natively under the
  interpreter) ran the FULL cap at ~99% CPU with NO defect
  diagnostic and did not finish — the deepest flight yet
  (flight 1 died at the frame ceiling; flight 1b at the
  scalar-top slot_get; this one died of patience, not
  defects). The cap's alarm killed the wrapper but orphaned
  the build process (180+ min CPU at kill time); the orphan
  was killed and the selfcli lock healed (stale-owner law).
  The open question for the N1.x row: raise the cap (a
  completion-vs-wedge decision needs evidence — e.g. an
  irgen-phase progress marker) or profile the remaining hot
  loop first; the named live-across sweep debt is the prime
  suspect.
- **W.0.2.5a + W.0.2.5b LANDED** (the registration's two rows,
  one landing commit): boot's emit_enum.c seats the
  string-literal arm (k.strequal over the parked lanes — the
  ptr lane rides the pre-switch push; the literal folds into
  the pool, the concat folder's law) and the struct-pattern
  walk (fields load at their byte offsets into fresh slots,
  the sub-pattern recurses — the field-access emit's own load
  shape, layout_of under the struct's HOME module); the self
  lower seats the twins (low_pat_lit's NodeKind.Str arm BEFORE
  the scalar-top split — a string scrutinee is always a row;
  pat_field_base/low_pat_struct/collect_binders/the struct
  or-alternative with loaded rows as join temps).
- **The three checker finds the probes surfaced** (each fixed
  in the landing commit): (1) a GENERIC struct instance's
  field binders wore the raw 'T' in BOTH checkers —
  bind_pattern (boot) and pat_binders/pat_irrefutable (self)
  now substitute the scrutinee's type arguments (the
  member-access law's twin); (2) the SELF match_exhaustive
  returned false for a struct scrutinee WITHOUT bailing — the
  acceptance gap hid behind the lower's stale refusal all
  along; it now refuses with boot's message (pinned by
  tests/diag/pat_struct_exhaustive_test.rho on both roads);
  (3) the self low_match granted a string scrutinee ONE scalar
  lane — the Buf2 pair needs two (latent: no lane-reading
  pattern arm existed before 5a).
- **THE NESTED OR-BINDER DEFECT** (found by this session's own
  edge-case sweep, a PRE-EXISTING class): a binder nested
  inside a row sub-pattern of an or-alternative — `(0, (b, c))
  | (1, (b, c))`, or a struct field's sub-pattern — never
  parked as the self road's join temp; the join block read a 0
  placeholder and the arm body printed zeros (boot correct all
  along; the tuple twin latent since W.0.2.3b). The fix threads
  the OrJoin through every nested pattern walk — low_pattern's
  PatBind parks its value when a join rides, and the tuple/
  struct/variant sub-walks pass it down — with the ornest rows
  (tuple_test.rho, pat_struct_test.rho) pinning both parkings
  (the first alternative's hit and the second's). RE-LEARNED
  the hard way: this edit landed WHILE a smoke battery was
  mid-flight — the battery's later rho-self invocations read
  the edited compiler, tainting the run (the session-56
  no-edits-during-smoke law); the run was killed and re-flown
  clean.
- **THE PEEK-KEEP NATIVE DEFECT** (the smoke's own find, born in
  48a7d04 with the weak.get peek law itself): the h4 slice's
  `Retain(Reg(sbase+1))` keyed the Some row's i32 LANE type —
  the native driver's retain gate refuses non-managed regs, but
  the wasm road has no such gate, so only the native build of
  the weak family refused (`native: retain over 'a non-managed
  value'`, native73's row; the h4 sessions verified the peek on
  the wasm road only, and the smoke had not run whole since).
  Bisected from native73's smoke failure across the history
  (2f9516f green → 48a7d04 red). THE FIX CAME IN TWO LAYERS,
  each exposed by fixing the one before: (1) the lower's peek
  now emits boot's twin — a DIRECT k.retain/k.release CALL over
  the slot read (the gate's own Ref-arm rewrite shape, seated
  on both roads' kcall tables); (2) with the build unblocked,
  native73 EXECUTED wrong (rc 4: the masked-death row) — the
  native weak_get twins parked the DEAD BLOCK'S POINTER in the
  None row's payload lane (`mov x1,x0` / `mov rdx,rdi`; the
  wasm twin parks 0), and the peek's retain over it
  RESURRECTED the dead block's rc (probe #2 read Some). The
  None path now parks 0 (the wasm twin's law, boot's own
  comment had named it: "None's 0 rides the pool guard") and
  the native k.retain/k.release twins (amd64, arm64-linux, mac)
  grew the ZERO GUARD — the wasm pool-guard's native twin
  (test/cbz → ret), so a None payload retains/releases
  nothing. Battery pins: the H2a blob lengths re-pinned
  (amd64 284→309, arm64 288→304) and the weak-family block
  grew the None-parks-0 + zero-guard byte/word pins on both
  ISAs. weak_linger_test byte-identical on both roads after.
  The smoke's shared-loop fail() label still says "native9" —
  a stale label from the loop's single-probe era (it named
  native73's failure misleadingly); to be reworded with the
  next smoke edit.
- **The review's own improvements to the staged tree**: the
  struct-pattern emit resolves the layout under ts->home (the
  variant arm's ps->home law); the staged native84 probe split
  into native84 (string-lit patterns) + native85 (struct
  patterns) so each row's acceptance carries its own probe;
  the or_join_tail helper deduplicated the tuple and struct
  or-alternative tails.
- native83 (session 72's row-context literal-pattern E2E)
  landed with its staged smoke legs — the bool/float payload
  literal classes now have native-road coverage.
- Verification: `rho test tests` 377/377 (boot); diag 164/164
  with the pat_string_lit refusal pin RETIRED (5a's law) and
  pat_struct_field_test.rho added (the unknown-field negative —
  both compilers' diagnostics share the `no field 'z'`
  substring); selftest 2267/0; both roads byte-identical on
  pat_string_test, pat_struct_test, tuple_test (the ornest
  rows), pat_row_lit_test, and native84/85 (wasm lanes);
  superdiff 367 pass / 0 fail / 9 skip (harness artifacts,
  re-flown clean after the mid-flight-edit taint was caught);
  battery_native 124/124 (the peek re-pins); native_smoke legs
  3+4 green for native84/85 (both arches + the mac host lane —
  the final re-flight after the native83 stage-out).
- **THE SUB-32 NEGATIVE-PAYLOAD ISEL DEFECT** (native83's own
  find, the probe's exact purpose — REGISTERED, not yet fixed):
  a NEGATIVE sub-32/int payload binder misreads on BOTH native
  isels — the park stores the 32-bit word (`mov w11,w0`; `str
  x11` parks 0x00000000FFFFFFFF) while the read and the compare
  run 64-bit (`ldr x10`; `cmp x0, x17` with the full -1) —
  `Neg.S(0-1, 0-2)`'s binder a reads 4294967295 ≠ -1 (rc 16;
  the same class takes H.P(0-7)'s n and every negative i32
  computed payload; POSITIVE values pass — the u8-255 rows were
  green — which is why no prior E2E caught it: no fixture ever
  matched a negative literal payload or bound a negative one
  on the native roads). Repro: /tmp/negmin.rho (boot 42,
  self-wasm 42, mac-native 16). The fix needs the isel's
  lane-0 slot law settled (sign-extend at the park, or the
  width-correct read+compare) — its own N1.x cut; native83
  (the row-context literal E2E) stays STAGED with it, its
  wasm-road value landed now as
  tests/lang/pat_row_lit_test.rho (both roads byte-identical,
  the class's first coverage on any road). The smoke's stale
  single-probe-era fail() label ("rho-self native9 build")
  reworded to "probe build" — it named native73's failure
  misleadingly during the bisect.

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
