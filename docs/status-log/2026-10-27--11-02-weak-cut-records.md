# Status-log archive — 2026-10-27 … 11-02: the W.weak row's landed cut records

Moved VERBATIM from
[phase-w-production.md](../roadmap/phase-w-production.md) at the
1,400-line soft cut (session 115): ids, wording and pins untouched, so
every commit message or code comment that names one still resolves.
The row keeps one pointer per landed slice; the live registrations
(the var-nested wall map, the S1.3 ladder, the WeakVec family behind
it) stay in the row.

  [CUT 1 LANDED 2026-10-27 — the audit finding first: the row's
  "zero language surface" premise was STALE; `weak[T]`/
  `weak.from`/`weak.get`/the wrc counting twins on BOTH wasm
  kernels AND every native seat had already landed through
  W.0.2.3h (sessions 65-67) and N1.1 (session 55,
  k.wretain/k.weak_get/k.wrelease on rt_amd64/rt_arm64, native73
  execs all four roads) — cut 1's real work was the ROW'S OWN
  ACCEPTANCE plus the seats the audit found missing: (1) THE
  HEAP-BUMP PROBE — a new §12 protocol row `// probe: heap`
  (spec amended): after a clean run the runner appends the
  allocator's final bump word to the captured stdout as one
  ordinary pin line (`heap: bump=<n>`), the allocation-count
  witness — a reclaimed block is reused (bump flat), a
  leaked/parked one never returns (bump grows); seated in BOTH
  runners (boot testrun.c + self runner/lib.rho, WRun.heap_bump
  in interp.c and run.rho — the state word read before the
  instance's memory dies; malformed values and the
  expect/concurrent combinations refuse by name, byte-identical
  roads; 4 testruntest rows). (2) THE CYCLE FIXTURE —
  tests/lang/weak_cycle_test.rho (GREEN: Vec is the zero-safe
  hole the construction needs — Option fields leak today, see
  the finds; 10 iterations, parents=10 children=10, bump 66496
  boot / 66448 self — one pair's worth of blocks) beside
  strong_cycle_leak_test.rho (RED: the strong-strong twin,
  parents=0 children=0, bump 68224 boot / 67744 self — §1.1's
  closing no-GC law pinned as the leak's own number). (3) THE
  SENTINEL AT LANGUAGE LEVEL — weak_during_drop_test.rho
  (alive=true, then None DURING the target's own drop, through
  §24-5's allowed self.method() receiver — the shape the
  kerneltest comment had called impossible; byte-identical
  roads, bump 65840). (4) THE PARK/COPY/OVERWRITE LAWS —
  weak_pin_test.rho (a view pins a dead block; a param copy's
  death does not unpin; bump 65840) and weak_overwrite_test.rho
  — which found and HEALED a real defect on BOTH roads: a
  weak-typed field's overwrite NEVER released the view it
  replaced (the old target parked forever; the pre-fix bump
  66000 → 65856 post-fix, byte-identical roads). (5) THE SELF
  ROAD'S STALE H1.20 GATE LIFTED — a weak STRUCT FIELD refused
  to lower on self ("rides H1.20 (weak)") while boot accepted
  it; lay.rho's gate was stale (the walker's WWrel and every
  counting site already routed the Weak lane) — the gate lifts,
  the walker bit forces, and lower.rho's overwrite gains the
  Weak-lane release (boot's emit_stmt twin). TWO PRE-EXISTING
  FINDS RECORDED, NOT FIXED (out of the weak lane, in the
  freeze-audit note): enum payloads of let bindings never
  release (Option.Some(Inner) leaks the payload, both roads
  byte-identically — the cycle fixture rides Vec because of it),
  and the roads' FIRST VEC BUFFER differs by 48 bytes (a
  pre-existing emitter divergence the probe exposed; the cycle
  pair pins bumps road-locally — boot in the fixtures, self in
  the battery rows). PINS: the 5 fixtures (3 ride the re-host
  floor, byte-identical bumps) + 3 battery rows in
  battery_selfrun_floor (self_run all five, out1 equality +
  WRun.heap_bump asserted) + 4 testruntest probe rows + the
  canaries UNMOVED (the emission changes touch only
  weak-field-overwrite programs — the seeds carry none).
  Verification: selftest 2277/0; rho test tests 439/439 (out.txt
  regenerated); the re-host floor green; battery rows 3/3.
  CUT 2 OWES: the stdlib Weak companions (Map/Vec), the RC
  campaign re-measure, and the enum-payload release defect (the
  Option field hole).

  [CUT 2(a-1) LANDED 2026-10-31 (session 106) — weak.none whole,
  the zero-safety law found live, and the accessor half BLOCKED
  by the generic-body check (registered below): (1) THE LANGUAGE
  SURFACE — `weak.none`, the null view: spec §9 amended; boot
  (ND_WEAK_NONE: parse/check/emit/dump/fmt/lsp/walk seats) and
  self (NodeKind.WeakNone: pexpr/check/lower/driver/fmt/walks)
  landed byte-identically; the want law mirrors Option.None (a
  weak[T] want supplies T; no want or a non-weak want refuses by
  the same message on both roads); the wasm emission is the 0
  handle in the weak slot shape. (2) THE ZERO-SAFETY LAW — a
  REAL find: wretain(0) WROTE wrc at address 4 (memory
  corruption) and weak_get(0) loaded rc from address 0 (reading
  the header region — 'some' on the null view); all THREE weak
  kernel fns on all THREE runtimes gained the pool-boundary
  guard (boot kernel.c + self kernel_core.rho: the pooltop
  unsigned compare; rt_arm64: sretain's boundary idiom;
  rt_amd64: k.release's zero test) — the null view retains,
  releases, and reads as None everywhere. (3) THE PINS —
  tests/lang/weak_none_test.rho (six behaviors: the null get,
  the from'd twin alive, the overwrite releasing the replaced
  view, the fn-param copy/death no-op, the target's death read
  None, the still-null binding; heap probe boot 66400) + the
  battery_selfrun_floor row (self road's 66352 — the two roads'
  pre-existing 48-byte first-Vec divergence, the cut-1 record's
  own law) + tests/diag/option_weak_payload_test.rho (the
  Option[weak] boundary refusal, pinned on BOTH roads — which
  found and healed a PRE-EXISTING text divergence: self's
  lay.rho gate said 'weak payloads ride H1.20' where boot's
  emit_enum says 'weak and fn payloads ride the weak-views wave
  (B7.5 part 3)' — the stale H1.20 text aligned). (4) THE
  ACCESSOR HALF BLOCKED, registered with the precise finding:
  Vec.get_weak/Map.get_weak as written CANNOT ride the generic
  containers — the checker checks the GENERIC BODY at the
  declaration and `weak.from(v: T)` refuses ('takes a struct
  reference, got T') before any instantiation exists; the bounds
  system is trait-only (Eq/Ord/Hash/Show/Drop/Default — no
  struct-ness bound), and the dedicated WeakVec/WeakMap family
  hits the same wall at its own push. The registered resolution
  shapes: (i) a Ref-class bound in a future trait-law window
  (W.register's territory), or (ii) a checker deferral of
  weak.from's operand check to the instantiation (the
  Option-payload law's own precedent — layout checks defer, the
  operand check does not). CUT 2(b) — the enum-payload release
  defect — remains the row's next open half.]

  [SHAPE (ii) LANDED session 113 (2026-11-02, the window's second
  half) — the deferral whole, and TWO findings beside it: (1) the
  ACCESSOR shape (a) is PROVEN impossible beyond the bounds wall —
  Vec.get_weak(i) -> weak[T] would have to PEEL weak off the
  element type, unexpressible without a weak-element bound (a
  WeakVec sketch in std failed exactly there: var-nested
  instantiation Vec[weak[T]] inside a generic body does not
  unify — the deeper checker work the family really needs,
  registered); (2) the deferral exposed a LATENT PARITY DEFECT:
  self's checker never validated weak.from's operand AT ALL —
  weak.from(5) built weak[i32] WHOLE, silently (boot refused at
  the declaration) — self now carries boot's text at the
  CONCRETE operand ('weak.from takes a struct reference, got X',
  the roads' own prefix law aside), deferring only bare type
  parameters exactly as boot does (the merged gparams scan; the
  generic impl's own params ride the Eq-bounds law's arm). The
  instantiation's re-check refuses the non-struct substitution on
  both roads (tests/diag/weak_from_i32_test.rho; the green twin
  tests/lang/weak_from_generic_test.rho — the deferred generic
  fn, the struct instantiation reading alive). The WeakVec
  lifecycle family stays REGISTERED behind the var-nested
  instantiation work its sketch exposed.]

  [THE PEEK-KEEP HOLE LANDED session 113 (2026-11-01) — the keep
  dies on EVERY exit, both roads: BOOT seats it in the scope
  machinery (a ScopeEnt planted at the retain, driven by the
  payload type's plain rc release; the return/break cleanups
  release it, the match's tail releases AND POPS the ent, so each
  runtime path fires exactly once — a first attempt that only
  moved the release to the enclosing scope's end was RED on
  weak_none_test's resurrected row: the keep's liveness window is
  the match itself, a pinned law, not an implementation detail);
  SELF threads the keeps (Lower.keeps, sp-indexed, each entry the
  retain call's dst reg plus the loop depth at the match seat):
  the join releases down to the match's base mark, a RETURN/
  become releases to 0 BEFORE its unwind (LIFO), and a BREAK/
  CONTINUE releases only the keeps whose match the TARGET loop
  encloses (LoopCtx.stack_idx; their joins are inside the loop,
  skipped by the jump — the outer keeps survive to their own
  joins, exactly-once, the survivor row). THE WITNESS:
  tests/lang/weak_keep_exit_test.rho — the arm-return path, the
  break path, and the survivor (an inner-loop break inside the
  match's arm must NOT release the outer keep; a double release
  traps) — RED on pre-fix boot (ret-still-alive, rc 1), GREEN
  both roads (drops 1/2/3; boot bump 66208, self 65984 — the
  roads' standing 48-byte Vec divergence), the battery_selfrun
  floor row beside. THE SET-HOLE (the wrc parking, the second
  accounting hole) REMAINS REGISTERED in the queue.]

  [THE SET-HOLE LANDED session 113 (2026-11-01, the same night) —
  the old view's wrc releases at the element store, and the find
  grew a THIRD finding on the way: the SELF road refused the
  whole Vec[weak] element-STORE road ("this element kind rides a
  later wave" — elem_width_of's missing Weak case) while boot
  accepted it: a standing PARITY DEFECT, never caught because no
  fixture ever stored through a weak element on self. The width
  case (one i32 handle lane, 4 — the Atomic/Shared law's own
  row) unrefuses the road; the release arms: boot's
  emit_index_store_target gains the TY_WEAK old-element wrelease
  (the field store's own law, mirrored), self's low_index_store
  gains the Weak-lane Load+Release in the plain-store arm (irgen
  routes k.wrelease). THE WITNESS, held honestly: the wrc leak is
  behaviorally UNOBSERVABLE in-language (addresses are never
  observable — the reclaim gate's linger shows nowhere), so the
  census is the only witness class, the registration's own
  method: boot's Vec.set instantiation gains EXACTLY ONE wrelease
  call pre→post (the wats byte-differ; the first comparison read
  IDENTICAL wats — a stale binary from a stash-mtime race, the
  forced-rebuild pair differs), self's instantiation reads
  wretain 1 / wrelease 2 (the path-read's +1 absorbed by the
  element, the old view released, the param's own death —
  balanced) where the pre-fix road produced NO module at all.
  tests/lang/weak_elem_overwrite_test.rho pins the behavior both
  roads (drops AGREE at 22; bumps pinned per-road, boot 66736 /
  self 66656 — the roads' allocation-order noise) + the
  battery_selfrun_floor row (the self road's unrefusal is the
  row's own point). Registered follow-up: the census as a
  standing TOOL (a watdiff-mode helper counting kernel calls per
  fn — tonight's ad-hoc greps mis-mapped fn indices twice; the
  import offset and the beside-source/beside-output wat split
  are the two traps).]

  [THE READ-ARM LANDED (session 114, 2026-11-02) — CUT 1 the
  discard seat (its own commit, the parity heal: self's ExprStmt,
  the defer replays, low_block_stmt's tail, low_arm's vreg-None
  tail, low_match's !is_value arm, and low_stmt's comptime-folded
  If return — low_discard_val is the emit_discard_value twin),
  and CUT 2 the read arm whole WITH a third find the landing
  itself forced: **BOOT'S WEAK CELL WIDTH WAS 8** — elem_width's
  elem_size fallthrough sized the weak handle at 8 where self's
  elem_width_of seats 4 (the Atomic/Shared one-i32-lane row's own
  precedent); each road was internally consistent so every
  fixture passed (all indexed element 0, where the strides
  coincide), but the roads' weak-element layouts DISAGREED and
  boot's set-hole old-view release (hardcoded stride 4, correct
  against the true layout) read the WRONG SLOT at index >= 1 —
  releasing padding bytes as handles, a no-op on zeroed padding,
  so the replaced view's wrc leaked on. The fix: elem_width's
  TY_WEAK case returns 4 (boot now agrees with self whole, and
  the set-old-release reads the true slot). THE STRIDE FIND'S
  OWN PAYOFF: it moved the fixtures' allocation sizes enough
  that the read-arm under-count became RUNTIME-PROVEN through
  the reclaim gate — a scrutinee read unpinned a stored view,
  the target's death reclaimed the block through the open wrc
  gate, and the next printf's string-builder recycled it: the
  following read answered SOME with the recycler's bytes (8 —
  the wrong-alive shape the original registration held
  unforceable; the churn-alloc witness now pins it). THE SEATS
  LANDED: boot emit_index's TY_WEAK lane (load + wretain),
  boot ND_FIELD's weak tail keep, self low_index's and
  low_field's Retain arms (the op routes to k.wretain by the
  vreg's Weak type — irgen's own law). THE CENSUS, post-fix:
  read_two (a bound read, a bare discard, a get-peek scrutinee)
  counts wretain=3 / wrelease=3 on self EXACT; boot 3/4 (the
  fourth release is the dual-path tail's static duplicate, the
  documented exception); field_read 2/2 self, 2/3 boot —
  balanced dynamically whole. PINS: tests/lang/
  weak_read_arm_test.rho (the elem/field/bind pin rows under
  churn allocations, both roads green; boot bump 66768) + the
  floor row (self 66672) + weak_elem_overwrite's bump re-pinned
  (66736 -> 66752, the 4-byte cells' allocation shift) + THE
  STRIDE FIXTURE'S OWN PIN, tests/lang/weak_elem_stride_test.rho
  (index 1 and 2 reads, the set at index 1 replacing exactly
  that view; boot bump 66992) + its floor row (self 66944) —
  the cell law's permanent index >= 1 witness (the coverage gap
  the defect hid behind: every earlier fixture indexed 0). TIERS:
  selftest 2277/0; suite 460/460; floor 29/29; front 54/54;
  stmt 50/50; wasm 15/15; inc 8/8; ckcache 17/17; the self
  canary byte-HELD. The W.weak row's read-side registration is
  thereby CLOSED — the remaining queue: the S1.3 enum-payload
  ladder (CUT 2(b)) and the var-nested instantiation work the
  WeakVec sketch needs.]



## Appended 2026-11-08 (row D2's verbatim-move law) — the W.weak row's remaining landed records

Moved VERBATIM from
[phase-w-production.md](../../roadmap/phase-w-production.md)
at the docs soft cut (the row closed whole the same day; ids,
wording and pins untouched, so every commit message or code
comment that names one still resolves).

  [THE COMPANION HALF REGISTERED docs-first 2026-10-31, session
  104 — THE OPTION[weak] BOUNDARY IS THE DESIGN'S CENTER: the
  probe (`Vec[weak[Inner]]`, push then get) refuses to COMPILE —
  Vec.get returns ?T, and Option[weak[T]] is an enum with a weak
  payload, refused at the layout by B7.5 part 3's payload law
  (weak and fn payloads ride no enum, by design since 0.1.0).
  The natural companion shape is therefore IMPOSSIBLE as-is, and
  the API must never route a weak view through an Option. THE
  SHAPE CANDIDATES, for the docs-first decision: (a) ZERO-VALUE
  ACCESSORS — `Vec.get_weak(i) -> weak[T]` and Map's twin, the
  miss answering the NULL WEAK HANDLE (0 — the same zero weak
  views already carry; `w.get()` on it answers None, the existing
  sentinel law doing the aliveness check where it belongs, at the
  view, never in the container); (b) A DEDICATED WeakVec[T] /
  WeakMap[K,T] wrapper owning the compaction law (iteration drops
  dead entries — no GC callback exists, so liveness compaction is
  the wrapper's own iteration-time work). (a) is the minimal
  additive surface on the EXISTING containers (new methods, no
  new types, the wrc counting untouched — the view copies retain
  wrc per §1.4 today); (b) is the honest lifecycle container but
  a new std family. THE REGISTERED PICK: (a) first (small,
  additive, unblocks the parent-pointer/observer shapes the row
  names), (b) registered behind it for the cache shapes that need
  compaction. **(a)'S OWN PREREQUISITE, found scoping it the same
  hour: the surface has NO NULL VIEW — `weak.from(p)` is the only
  constructor (spec §9), so the miss answer needs `weak.none`
  (the 0 handle the lanes already carry, the pool-guard law's own
  zero) as an ADDITIVE language surface: spec §9 amendment, the
  parser/checker seats on both compilers, the zero-safety law
  (weak's zero is the null view), THEN the std accessors. The
  second probe confirmed the storage laws already stand: a
  Vec[weak[T]] push/vec-death/target-overwrite frees whole today
  (drops=1) — only the ACCESSOR and its null spelling are owed.
  Both roads byte-lawed, tests/std rows + a cycle fixture riding
  the new accessors, the probe's refusal pinned as a diag row
  (the boundary is a LAW, not an accident).]
      [THE ACCESSOR HALF (shape (a)'s own second cut) FLOWN and
      REVERTED GREEN session 124 (2026-11-04) — BLOCKED ON THE
      VAR-NESTED WALL, exactly as the register below predicted:
      the free-generic form `get_weak[T](v: Vec[weak[T]], i)
      -> weak[T]` (the miss answering weak.none) LANDS CLEAN ON
      BOOT — the fixture ran whole (the hit read, the null-handle
      miss, the scoped target's death naming the view dead, the
      overwrite seating a live view, drops=1, boot bump 66384) —
      but SELF's overload pick unifies Vec[weak[T']] against
      Vec[weak[Concrete]] and dies at unify_into's MISSING WEAK
      ARM ("no overload of 'get_weak' matches"), the rung-(3)
      coupling the register named ("the Weak arm and the deref
      discipline are ONE cut"). Both sides reverted green per
      the wall's own law; the accessor is the rung's simplest
      live probe and rides the checker-core rework's window.]
      [SHAPE (b)'s FIRST HALF LANDED session 132 (2026-11-07,
      later): WeakVec[T] on std.collections — the weak-view
      container owning the compaction law (compact() rebuilds the
      slots over the live views; len() is the storage truth;
      view(i) answers the i-th LIVE VIEW; each() iterates the
      compacted live set). THE SEATING LAW it landed with: the
      accessor answers VIEWS, never peeked Options — a weak
      return is wrc-sound at every fn boundary, while a RETURNED
      Option[peek] crosses boundaries without the +1 its type
      claims (THE PEEKED-OPTION OWNERSHIP ROW, registered with
      this family, the read-arm's remaining law): a peeked
      Option's payload is owned by NOBODY (k.weak_get retains
      nothing — the consumer's keep seats it), so every
      type-trusting lane over-releases one rc — the measured map,
      both roads identical: the INLINE match-with-BINDER is the
      one balanced consumer; the inline wildcard/named-let/
      wildcard-match forms each over-release one rc per call;
      ANY fn-RETURN of a peeked Option over-releases even for
      binding callers (the death walks and the return lanes trust
      the type). Values survive only by allocator luck (no churn
      between the release and the read) — the premature-reclaim
      class, trigger-narrow (a non-binding consumer of a .get()
      result) but real. THE TWO FIX DIRECTIONS, for the owning
      window: (a) RETAIN-AT-PEEP + the temp-walk completion (the
      uniform ownership law — every enum-value temp death walks,
      closing the tag-only consumer leak that rejected
      retain-at-peek in W.0.2.3h's corpus; an S1.3-class emit
      arc), or (b) ORIGIN-TRACKING (the peek flag on the call's
      sem; the death/return lanes skip the payload release for
      flagged temps — narrower, but checker-state-threaded).
      Fixture: tests/std/weakvec_test (the whole-program rc
      ledger pinned: exactly ONE death, the survivors intact,
      both roads byte-agree) + the floor row. WeakMap[K,T] stays
      registered behind (the parallel-storage twin).
      [THE OWNERSHIP LAW LANDED session 132 (2026-11-07, the
      night's last arc) — THE PEEKED-OPTION ROW CLOSED WHOLE, both
      roads, three seats + one polarity find: (1) THE KERNELS
      RETAIN ON SOME — build_weak_get's if-result ref lane (the
      wasm kernel ×2: boot's C and self's kernel_core; the native
      twins: rt_arm64_pt's alive path calls fn_k.retain, rt_amd64
      _pt's moves rax before the tag clobbers it; the mac road
      delegates to the shared arm64 builder); THE POLARITY FIND,
      the flight's own: local 2 is the ALIVE cond — the first cut
      rode dead-polarity arms and every Some answered ref 0 (the
      arm binder read pool-header bytes — 16, the wrong-alive
      signature up and down the weak family). (2) THE MATCH'S
      DEDICATED SCRUTINEE KEEP RETIRED — emit_match's peek_keep
      seat and self's lowixe twin: the generic managed-enum park
      owns the scrutinee's death on every road (the walk at the
      tail, the divergence paths' cleanup). (3) THE COMPARE'S
      OPERAND WALK RELEASES PEEKS — enum_eq_operand_owns answers
      true unconditionally on both roads: the tag-only consumer's
      leak (the W.0.2.3h rejection, `w.get() != Option.None`)
      closed by the same law. THE WITNESS SET: the four consumer
      forms (wildcard let, named let, wildcard match, binding
      match) and the fn-RETURN lane all balanced through the drop
      oracle — tests/lang/weak_peek_own_test (four survivors
      intact, zero stray deaths, both roads + the floor row);
      suite 504/504, selftest 2285/0, batteries front/stmt/ir/
      wasm/native/macho whole, both canaries re-pinned ONCE with
      double-build determinism (the deliberate-emission-change
      law), the linger wat refreshed. THE DURING-DROP SENTINEL
      holds through the law (§24-5's balanced transient retain
      rides the sentinel exactly as before — the fixture's row
      green both roads).]
      [THE FIRST FLIGHT'S DATA (session 132's window tail,
      reverted green): direction (a) is VIABLE and measured — the
      kernel change ALONE (retain-on-Some in build_weak_get, the
      if-result ref lane replacing the select) balances ALL FOUR
      consumer forms (the m10 battery: wildcard/named/wildcard-
      match/binder all clean, drops=0); the second seat — retiring
      emit_match's peek_keep so the generic managed-enum park owns
      the scrutinee's death — CORRUPTS the match-binder arm reads
      (r=16, the recycled-bytes signature: the park's release
      fires before the arm binder's read on the return path — the
      whole weak fixture family reads 16). THE REMAINING SEAT:
      the park's liveness window vs the arm binder's read window
      (the S1.3 arm-conversion lane) — the flight wants the park
      to hold through the arm's value evaluation. A two-seat
      flight: kernel retain + the park-window fix; the re-pin wave
      (both canaries, the weak fixtures' .wat/bump pins) rides the
      landing.]
