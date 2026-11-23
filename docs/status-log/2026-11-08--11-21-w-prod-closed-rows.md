# Status log — 2026-11-08 … 11-21: the production line's closed-row records (W.rm / W.weak / W.paystamp / W.ffi-native)

The four CLOSED rows' full landed records, moved verbatim from
[../roadmap/phase-w-production.md](../roadmap/phase-w-production.md)
at the 2026-11-23 cut (the file rode the ~1,000-line protocol
line through the 0.4.0 window; the D2 precedent's third
repayment for this file): W.rm (the io.remove seat, sessions
124–126), W.weak (weak references whole, sessions 106–133),
W.paystamp (the payload-stamp law, session 134), and
W.ffi-native (the native C lane whole through the sanitizer
row, sessions 161–181 — D2 CLOSED WHOLE with it). The rows
keep one pointer each in the phase file; ids, pins and defect
references resolve here. The index is
[docs/status-log.md](../status-log.md); the roadmap index is
[TODO.md](../../TODO.md).

- [x] **W.rm (0.3.x, small) — THE io.remove SEAT**: LANDED whole
  across sessions 97–129 — every acceptance arm green and
  witnessed: the seat itself on every road (std.process.unlink,
  sessions 112/113 — boot's C seat, the wasm VM's preview1 twin,
  k.unlink on all three native lanes), the battery rows +
  the port map row, the par waves' per-record unlink, and the
  mint sweep (session 124 — §4's registered-but-unbuilt law,
  the manifest schema 6→7 with the mint's own COARSE, every
  dead anchored path unlinked, battery_inc's ninth row the
  witness) plus the asm-fragment index (30600ca — the store's
  last unswept family, inc_namesdig/iprobe_key_of unified, the
  conservative rotten/empty/early-refusal edges, battery_inc's
  tenth row the witness). TWO LIVE-E2E RIDERS stand registered
  in the brackets below (they were never this row's acceptance
  arms — they are confirmation seats for the next child mint
  window): the per-record unlink's live E2E over a minted
  child, and the asm sweep's live E2E over the same.
  [2026-11-09 correction, session 138: the riders' first flight
  found the row's own record overstated by one arm — the
  "par waves' per-record unlink" never landed (no join-side
  retire existed tree-wide; a single hello-scale PARK:4 build
  through the full12 child left 46 parw records, and the full11
  sandbox carried stale parw0 records as the quieter earlier
  evidence). LANDED 2026-11-09, TWO SEATS: (1) the retire rides
  every wave-join read site (w0/w1 in par_workers, w2 in
  par_skip) through the remove seat — a decode-failed record
  stays as the failure's evidence; (2) THE HANDOFF SWEEP BELT
  (inc_handoff_sweep, at par_main's link close beside the store
  sweeps): the first inc-pair flight over the retire-law child
  left THREE parw0 rows behind on a GREEN run — a flaky
  un-read record class — and the belt retires every parw*/parip*
  row at the link's close (the iprobe ships never had a
  read-side retire at all and ride the belt whole), with
  battery_inc's eleventh-row sibling the white-box pin. The
  standing gate guard is inc-pair's tail (leg 16: the only
  standing seat whose PARK:4 builds fork real waves; the
  ring's own legs ride park=0 serial, and the boot VM's fork
  stub made the interpreted road structurally blind to the
  whole class). Both live E2E riders flew green over the
  freshly minted session-138 child.] The
  struct-by-value reseat behind the find was PROBED TO
  NOT-REPRODUCE and pinned (session 129 — 9f52d58's resolution
  law is the likely cure; the exact shape flies green on both
  read roads, RHO_TRAP_DEBUG armed).
  [the original registration and the landed records preserved
  below:]
  std.io has read/write but no remove, so the fork-parallel build's
  per-ordinal wave files (`build/parw0_/parw1_/parw2_<k>_<pid>_<ord>`)
  accumulate across builds — the pid suffix is load-bearing
  (concurrent battery waves fork sibling broods that would
  collide on deterministic names), so the sweep must be a real
  seat, not a naming change: `io.remove(path)` on every road
  (boot's C seat, the self wasm VM's unlink twin, the native
  unlink syscalls on all three lanes), both-arch battery rows,
  the port map row — then the par waves unlink each record after
  the parent reads it (and the store's unreferenced-record sweep
  at mint, incremental.md §4's registered-but-unbuilt law, rides
  the same seat). Registered 2026-10-28 (session 97; the
  accumulation measured ~hundreds of files per session, build/
  is ignored, `make clean` is the manual valve — hygiene, not
  correctness).
      [THE SEAT + THE HARNESS SWEEP LANDED session 112/113
      (std.process.unlink + k.unlink on all three native roads,
      native103/104 rows; tools/ships_sweep.sh between families).
      THE MINT SWEEP — §4's registered-but-unbuilt law — LANDED
      session 124 (2026-11-04): the store's rows retire at the
      mint's close. The manifest's schema moves 6→7, the header
      carrying the mint's own COARSE (the fold that keyed the
      sidecars — the old-side anchor a later mint needs to
      re-derive the dead rw_ paths; old schemas are plain
      misses, the store's own law); every path the OLD manifest
      anchored that the NEW rows no longer own — the record,
      its wv_ wave-seat twin, its rw_ sidecar twin, the row's
      literal rpath as the belt — unlinks through std.process
      .unlink, which now answers on BOTH roads (the native
      roads' k.unlink interception unchanged; the wasm-road
      plain body delegates to the preview1 twin — the body is
      dead code on native by the interception law, reachability
      prunes it, the argv-externs' own precedent). The asm
      fragments stay out (their key folds the live names
      digest; an index row is the registered follow-up).
      battery_inc's ninth row is the witness: the plan's
      order-stable shape, one real removal against a kept live
      trio, and the coarse-change arm (a moved interface key
      orphans every anchored path, live rows included — the
      vintage law's mechanics pinned). THE FLIGHT'S OWN FIND,
      registered: THE STRUCT-BY-VALUE RETURN RESEAT — the first
      cut returned an IncRead { rows: Vec[IncRow], coarse } by
      value and the gated-read row trapped OOB at entry
      (_start → inc_frag_try → inc_row_map → Vec.get →
      retain(garbage), 17 pages, RHO_TRAP_DEBUG's own path);
      standalone probes of the same shape (16-field rows, both
      the bound and the field-chain forms) run GREEN — the
      corruption is scale-dependent, battery-module-sized only.
      The landed shape keeps HEAD's rows-reader whole (the
      Vec[IncRow] return) and adds a separate scalar walk
      (inc_manifest_coarse) — the reseat itself was REGISTERED
      OPEN behind the ret-seats family (feb68e3's row): a fn
      returning a struct whose fields carry Vec[BigStruct]
      miscompiles the payload's rc at module scale on the
      interpreted road; the repro needs the battery's own module
      shape. [PROBED TO NOT-REPRODUCE AND PINNED session 129
      (2026-11-06): the first cut's exact shape — IncRead { rows:
      Vec[IncRow], coarse } returned by value from the io-reading
      reader — flew GREEN on BOTH read roads (the serial
      gated-read whole and the brood road's own read) inside the
      battery's own module shape, RHO_TRAP_DEBUG armed, 10/10;
      the trap's signature (Vec.get → retain on garbage,
      module-scale-dependent) matches the ORDER-PICK hazard's
      own (a same-named struct's layout flipping between definer
      and caller — a garbage field handle at a wrong offset),
      and 9f52d58's resolution law landed AFTER the find — the
      likely cure, unprovable directly without reverting the
      law. The pin rides the ninth row forever: par_skip's
      IncRead + inc_read_full (the production roads keep their
      HEAD Vec shape) consumed through inc_row_map — the first
      cut's own trap path; a return of the defect traps the
      battery.] THE ASM-FRAGMENT INDEX ROW
      LANDED session 129 (2026-11-06): build/inc/asmindex — one
      line, the build's NAMESPACE DIGEST, written at the LINK's
      close through par_link's mut copy-out (the manifest closes
      too early: rt grows inside the link road, so the fold's
      true value — extracted to par_mint.inc_namesdig, the ONE
      fold the wave now shares — only exists there); the sweep
      (inc_asm_sweep, beside the store sweep) composes every
      row's fdigs against the digest through the ONE key road
      (iprobe_key_of MOVED to par_mint so the sweep layer shares
      it without a cycle) and retires old-minus-new — the
      namespace law rides free (any digest change re-keys every
      path, the edit's own semantics), cross-vintage fragments
      stay for the manual valve, and a rotten index reads absent
      (the sweep skips). battery_inc's tenth row is the witness:
      the plan's three arms (a dead row's fragments, a SHARED
      fdig surviving through its live row, the digest-change
      orphaning), two real removals against one survivor, the
      index round-trip, and the unhex edges. REMAINING in this
      row: the par waves' per-record unlink after the parent
      reads it (the fork ships — native-child roads only; rides
      the next child mint window, ships_sweep.sh the belt until
      then), and the asm sweep's live E2E over a minted child
      (the white-box row is the landed proof; the park>0 roads
      alone run the sweep — same mint window).]
- [x] **W.weak (0.3.x, additive) — WEAK REFERENCES LAND THE SPEC'S
  OWN PROMISE**: §1.1 has carried weak views since 0.1.0 — the
  block header's `wrc` at offset 4, the Drop-time negative
  sentinel (`weak.get()` is None while the hook runs), the
  reclaim gate (memory reusable only when `rc` AND `wrc` both
  reach 0) — with zero language surface ever landed. This row
  lands it whole: `weak[T]` (a managed value — copies retain wrc,
  destructions release, §1.4's pure-local law), `weak.get() ->
  ?T` (aliveness is `rc > 0`), the runtime wrc seats on every
  road (the wasm VM's header twin included), the stdlib
  cycle-breaking shapes that TODAY LEAK BY CONSTRUCTION (parent
  pointers, observers, caches — a `Weak` companion on Map/Vec),
  and the RC campaign's follow-on re-measured weak-aware (the
  no-go'd transfer classes re-histogrammed with weak views in
  the corpus). Acceptance: a parent↔child cycle fixture provably
  FREES (red today — it leaks; the allocator's free-count probe
  is the witness), spec-law battery rows on both compilers
  byte-identical, and no elision regression (battery_ir +
  battery_native whole).
      [CUT 1 (the audit + the heap-bump probe + the cycle fixtures +
      the sentinel + the park/copy/overwrite laws) LANDED 2026-10-27
      — record moved VERBATIM to
      [2026-10-27--11-02-weak-cut-records.md](../status-log/2026-10-27--11-02-weak-cut-records.md).]
      [THE COMPANION HALF REGISTERED (2026-10-31) — the Option[weak] boundary, the shape candidates, and the registered pick: record moved VERBATIM to the weak-cut records archive ([2026-10-27--11-02-weak-cut-records.md](../status-log/2026-10-27--11-02-weak-cut-records.md), appended 2026-11-08).]
      [CUT 2(a-1) weak.none + the zero-safety law LANDED 2026-10-31
      (session 106) — record moved VERBATIM to the same archive.]
      [SHAPE (ii) the weak.from deferral + the operand parity heal
      LANDED session 113 — record moved VERBATIM to the same
      archive.]
      [THE ACCESSOR HALF FLOWN AND REVERTED session 124 (blocked on the var-nested wall, as predicted) — record moved VERBATIM to the same archive.]
      [SHAPE (b) FIRST HALF — WeakVec — LANDED session 132 with the peeked-Option ownership row registered: record moved VERBATIM to the same archive.]
      [THE OWNERSHIP LAW LANDED session 132 — retain-on-Some, the three seats, the polarity find: record moved VERBATIM to the same archive.]
      [THE FIRST FLIGHT DATA (session 132 window tail, reverted green) — record moved VERBATIM to the same archive.]
      [THE ACCESSOR HALF LANDED WHOLE session 132 (2026-11-07) —
      BEHIND THE RUNG-(3) IDENTITY LAW, which landed the same
      evening (the design row's pick (A), both roads, the record
      below): std.collections.get_weak rides the free lane's
      positional wrapper unify on BOTH roads (the parked flight's
      exact shape; the grammar's own law seats it FREE-GENERIC —
      a Vec method's receiver carries the owner's bare [T] and
      cannot express the Vec[weak[T]] receiver). Fixture:
      tests/std/weak_accessor_test (the hit read, the
      null-handle miss, the scoped target's death reading dead
      through the stored view, drops=1, boot bump pinned at the
      measured 66272) + the floor row (green through rho-self).
      Shape (a) CLOSES; the WeakMap/WeakVec companion (b) stays
      registered behind it for the compaction shapes. THE SECOND
      FIND, structural: THE MAP TWIN IS IMPOSSIBLE AS
      REGISTERED — Map's storage is keys/vals as []Option[K]/
      []Option[V], and Option[weak[T]] is the REFUSED enum
      (B7.5 part 3), so Map[weak[T], K] cannot exist at any
      price short of a Map storage rework; the weak-valued map
      shape belongs to shape (b)'s dedicated WeakMap family (or
      a storage variant), registered there.]
      [THE ROW CLOSES WHOLE (2026-11-08, session 133): every
      acceptance arm landed and witnessed — the cycle fixture
      FREES through the weak back-edge (weak_cycle_test's
      heap-bump probe, bump=65760 for ten pairs, the strong twin
      strong_cycle_leak_test pinning the leak-by-construction
      beside it), the spec-law rows byte-identical on both
      compilers through every cut, and no elision regression
      anywhere in the arc (battery_ir + battery_native whole at
      every landing, continuously since). The full surface:
      weak[T]/weak.get()/weak.from/weak.none, the wrc runtime
      seats on every road, the Drop sentinel, get_weak (shape a)
      and the WeakVec + WeakMap companions (shape b) complete,
      and THE PEEKED-OPTION OWNERSHIP LAW closing the read arm's
      last question (retain-on-Some, both roads, all consumer
      forms balanced). THE RC FOLLOW-ON, answered by
      construction: the re-measure's question — do weak views
      change the elision calculus? — is NO by the law's own
      shape. The wrc bumps ride their OWN ops (k.wretain/
      k.wrelease), disjoint from the rc retain/release pairs the
      window law elides; the ownership law's retain-on-Some
      lives INSIDE the kernel, below the IR scan (the weak_get
      call is an opaque breaker, the window law's existing
      soundness); and the corpus's weak fixtures ride every
      standing battery_ir/battery_native flight, so the
      weak-aware non-regression is carried continuously by the
      gate. The ad-hoc breaker-class histogram (session 93's
      /tmp/ox instrument, the no-go verdicts' own sieve) died
      with its arc — nothing downstream consumed its numbers,
      and the no-go verdicts themselves were elision-yield
      guides, not correctness laws. The edge battery
      (tests/std/weak_edges_test, this session) pins the
      companion family's boundary rows whole: the empty
      containers' zero forms, double-compact idempotence, the
      null view as a stored element, WeakMap's
      replace-with-a-different-target (the replace-release path,
      exactly one death in the ledger), and the freed key's
      re-seat after remove.]
  [THE VAR-NESTED WALL, MAPPED (session 114) and BROKEN (sessions 125-132, the ladder landed rung by rung) — the full map and every rung record moved VERBATIM to the rung-3 records archive ([2026-11-06--11-08-rung3-records.md](../status-log/2026-11-06--11-08-rung3-records.md)).]
  [THE RUNG-(3) DESIGN ROW (2026-11-06, docs-first) — RESOLVED 2026-11-07 (session 132): pick (A), alpha-renaming at instantiation under fresh names, LANDED WHOLE both roads; the design row, both candidates, and the landing record moved VERBATIM to the rung-3 records archive ([2026-11-06--11-08-rung3-records.md](../status-log/2026-11-06--11-08-rung3-records.md)). THE LANDED LAW: a callee tvars enter every unify dance under fresh names (#T<n>/#O<n>); the projection law keeps fresh spellings inside the seam; the acceptance answered by construction — both registered failure modes green with no deref/occurs patch.]
- [x] **W.paystamp (0.3.x, parity) — THE PAYLOAD-STAMP LAW**: LANDED
  2026-11-08 (session 134, three cuts + the docs row): Ty.App
  gains the declaring-path stamp seat (CUT 1, the mechanical
  wave — 126 sites compiler-guided, canary pinned), the syms
  build's second pass stamps every declaration signature at its
  home while the check field-read lane and the lowering's
  layout_for consult the stamp first (CUT 2 — the registered
  miscompile dies: `p.x` answers 7 on both roads, the
  layout-confusion variant refuses with boot's exact text, the
  store rides the same consult), and the consumer audit closes
  by measurement (CUT 3: the METHOD lane refuses loudly on both
  roads — ambiguous + the operator-trait home law; the STRUCT and
  ENUM PATTERN lanes name-resolve IDENTICALLY on both roads — a
  shared design law, patterns name types at the consumer like
  literals, registered as the row's design note; the
  same-variant-names-different-payload-widths gray zone agrees
  byte-for-byte; the offset-law rows — the site's x at a
  non-zero offset — pin the layout, not just the width). The
  full CUT records live in the session log (session 134). The
  registered design note stands: the pattern lane's
  name-resolution is a language-design question, not a parity
  gap — both roads agree, and any future stamp-first pattern law
  is its own row.
  [the original registration — the find, the design pick, the
  cuts — preserved verbatim below:]
  the shadow-home law's registered find (session 133, docs-first):
  the CONSUMER-side direct field read `p.x` on a value whose type
  crossed a signature is STAMP-CORRECT on boot (boot's Ty carries
  the resolved decl — `t->u.app.decl`, stamped where the
  annotation was resolved, `ty_eq` never reads it) but
  NAME-RESOLVED on self (the self Ty carries no decl —
  `lookup_type_closure`'s own law), so a site-declared same-named
  type STEALS the read: `mkpt2()` returns the home's
  `Pt { x: i32 = 7 }`, the site declares `Pt { x: bool }`, and
  `p.x` prints `true` on self, `7` on boot — silent miscompile
  class, PRE-EXISTING at HEAD (non-generic, proven with the tree
  stashed), invisible until the shadow fixture named the type.
  The layout half is worse: the site's `{ x: bool, y: i64 }` laid
  over the home's one-field struct reads past the payload. THE
  DESIGN (the registered question answered — a decl seat on
  self's Ty, or the payload consumer threading the declaring
  home): **a stamp seat on `Ty.App` carrying the DECLARING
  MODULE'S PATH** (a string, `""` = unstamped), not a Node/Module
  seat — `ty` sits beneath `parse` (parse imports ty; the model
  lives there so neither imports the other), so the seat must be
  bottom-layer; the path recovers the TypeSym through the home's
  own scope, which is exactly what boot's decl stamp answers. The
  WRITER rides the syms build's second pass (every fn's params +
  ret, struct fields, enum variant payloads, const/static/extern
  annotations, impl methods, trait members — each annotation App
  re-resolved at the DECLARING module's scope, stamped only on
  resolve success): syms build unconditionally (they are the
  name-resolution substrate), so cached-skip modules carry their
  stamps in every road — live, replay, and lowering never
  diverge. THE READERS (boot's resolution law, emit.c's own
  order): every decl-sensitive consumer consults the stamp FIRST
  — the check field-read lane (exprty's `lookup_type_closure`
  seat) and the lowering's `layout_for` — then today's
  name ladder as the fallback (unstamped Tys behave exactly as
  today; `same()`/`render`/the serialized forms ignore the seat,
  so the wire schema and every equality law are untouched). THE
  CUTS: (1) the mechanical seat — `App(string, []Ty, string)`,
  every construction sites `""`, every pattern a wildcard, the
  compiler's own exhaustiveness the guide; byte-identity the
  witness (no reader exists yet). (2) THE STAMP LAW — the writer
  + both readers + the shadow tree's payload rows END-TO-END:
  `p.x` answers `7` on BOTH roads (the generic clone's and the
  non-generic twin's), the site-only field name REFUSES with
  boot's exact text (`'Pt' has no field 'y'` — boot already
  refuses; self's steal lane dies), the store lane
  (`p.x = v` through `layout_for`) rides the same consult.
  (3) the consumer audit — the pattern lane on signature-crossed
  values, the enum unit-variant path lanes (lowidx/lowcall/
  tymap's name lookups), any other decl-sensitive seat the audit
  finds (each registered or fixed in the cut that finds it), the
  edge battery (a site shadowing a payload type whose field
  ORDER differs — the offset law, not just the width law), and
  the row's records to the log. Acceptance: the shadow fixture's
  payload rows green on both roads; the layout-confusion repro
  refuses on self as boot does; canaries byte-identical (the
  stamp moves no emission in a non-shadowed tree — resolution
  picks the same decl the import/closure ladder picked).
- [x] **W.ffi-native (0.4.0, RELEASE-BLOCKING; rides W.register's
  #[repr(C)]) — THE
  NATIVE C-ABI LANE**: W.R10 landed the wasm road's host FFI; the
  native road has none. Rides `#[repr(C)]` (already ordered in
  the W.register row): C-layout aggregates by value across the
  boundary, `extern "C"` declarations binding dlopen'd symbols
  (dlopen/dlsym/dlclose seats following the NATRUN syscall-seat
  conventions), the varargs tail (amd64 `al`), and the FFI
  whitelist's capability/thread interlock (the wasm lane's own
  law mirrored). Acceptance: a fixture calls libsystem's strlen
  AND a C-compiled helper dylib on both the mac and linux rows;
  every unmappable C type refuses BY NAME; refusal texts pinned both
  roads. THE COMPLETE CONTRACT adds stable C-symbol exports,
  static/dynamic linking, callbacks and reentrancy, ownership and
  allocator pairing, runtime initialization/shutdown, generated C
  headers/bindings, package/link metadata, and the explicit rule that
  no panic crosses C. Existing extern and `--export` behavior stays
  compatible; any new grammar registers before the 0.4.0 syntax close.
  The acceptance grows to a real SQLite-or-zlib consumer, a rho
  dynamic library consumed by C AND one of Rust/Go, callback/buffer
  ownership, sanitizer, package-lock, and cross-target rows. Safe
  rho's zero-UB promise stops at arbitrary external C behavior.
  D2a–D2f and the vertical proofs live in
  [`../design/interoperability.md`](../design/interoperability.md).
  This row cannot move to 0.5 while the release mission still includes
  native production use; an unfinished row delays or narrows that
  claim under `docs/evolution.md`. CLOSED WHOLE 2026-11-21 with the
  register's D2 row — imports and exports on every native target,
  static/dynamic linking, callbacks (the callee-saved park's own
  defect found and healed by the sanitizer row), varargs on every
  road, generated headers + Rust bindings + link metadata, the
  hermetic package-lock, the zlib vertical proof on all three
  roads, Rust and C consumers, and the cross-target matrix as gate
  leg 2m; the slice-by-slice record lives in the W.0.4 register
  file and [`../design/interoperability.md`](../design/interoperability.md).
