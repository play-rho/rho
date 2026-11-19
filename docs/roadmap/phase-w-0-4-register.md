# Phase W.0.4 — the 0.4.0 register: the closing window (0.4.0; the usability line, the register's own tail, and the evidence line)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

Registered 2026-11-10 (session 142, docs-first, user directive:
one pass, no dangling threads — the syntax closes in THIS
window, the line ships production-usable as a first-line wasm
language, the native roads usable for real tools). The register's
founding rows — **W.register** (the ordered breaking list) and
**W.ffi-native** — stay in
[`phase-w-production.md`](phase-w-production.md); items 1–3 of
that list have landed or are in flight (tuples as W.0.2.3b;
associated types as `type-system.md` §30, landed whole session
140; `#[repr(C)]` as §31, slicing now). This file registers the
execution line AROUND them: the decision group that binds the
window, seven waves that fill it, and the no-partial-landing law
that closes it.

**The mission line** (README + spec §10's own amendment, row
W.0.4.0f): rho 0.4.0 is **production-usable** — a first-line
**wasm** language (plugins, edge compute, serverless, browser
components) whose **native** binaries serve CLI and systems
tools. The two acceptance tables at this file's bottom are the
release gate's last two legs; a wave is not done until its rows
hold.

## The W.0.4.0 decision group (docs-only; lands FIRST — every wave below waits on it)

- [x] **W.0.4.0a (0.4.0) — THE LANDING RULE, AMENDED**: the plan's
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **W.0.4.0b (0.4.0) — THE Map[K, V] REORDER**: spec §30's
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **W.0.4.0c (0.4.0) — THE main PROTOCOL**: today `fn main()
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **W.0.4.0d (0.4.0) — THE SYMBOL-SPACE REGISTER**
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **W.0.4.0e (0.4.0) — THE NON-GOALS, LAWED**: the never-list
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **W.0.4.0f (0.4.0) — THE MISSION LINE + THE DOCS-CONSISTENCY
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **W.0.4.0g (0.4.0) — THE COMPATIBILITY CLOSE**: 0.4.0 is the
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [ ] **W.0.4.0h (0.4.0, RELEASE-BLOCKING DECISION) — THE VALUE/VIEW
      COMPATIBILITY AUDIT**: struct reference/value semantics, slice
      and string copies/views, `mut`, Eq/Hash and mutable Map keys,
      public error signatures, panic/Drop/main, extern grammar, and
      name resolution each receive an explicit ACCEPT / REJECT /
      RETAIN decision BEFORE G6. The open RFC is
      [`docs/design/value-model.md`](../design/value-model.md); it is
      not law and does not authorize a COW/value-semantics rewrite.
      Acceptance: every compatibility-sensitive row is decided with
      executable examples; any changed valid program is registered in
      this window; any retained behavior has a documented additive
      path for future capabilities; the whole tracked rho corpus is
      audited. Every accepted semantic change grows its implementation,
      conformance, migration, and public-documentation rows in the owning
      wave, all blocking G6; a decision alone never marks the change
      shipped. After the tag, no row may be reopened as an ordinary
      incompatible language update.
      [EVIDENCE ARC CUT 1 LANDED (session 157, 2026-11-13): the
      RFC's acceptance rows 1/2/3/4/5/9 now carry executable
      current-behavior pins — tests/lang/vm_copy_alias (the
      copy/alias matrix: scalars copy; structs, fixed arrays, and
      strings are handles; the enum binding's rebind leaves the
      source; closures capture handles as the shared view and
      scalars as copies), vm_substring (s[a..b] mints an owning
      copy — returned mints survive their source binding; the
      array lane's twin was already slice_fresh_copy), vm_map_key_
      hole (row 4's hole, pinned as CURRENT behavior: a struct key
      mutated after insertion strands the entry UNREACHABLE — the
      mutated shape hashes to another bucket and the original
      shape lands in the right bucket but compares unequal; and
      Map.keys() hands back the STORED key handles, the same hole
      through the key-returning API), vm_alloc_mint/vm_alloc_
      alias (row 9's cost table: ten LIVE slice mints cost 48 B
      each over the Vec baseline; ten live struct "copies" cost
      zero — the handle rides a +1 retain). Rows 6/8 ride the
      existing weak_cycle/shared/threads suites (the RFC's
      pointers); row 7 rides D2; row 10 is the migration audit at
      decision time. THE FLIGHT'S OWN FIND, healed in the same
      commit: the map-key fixture exposed a SELF-ROAD lowering
      defect — any Map instantiated at a user struct key whose
      NAME equals the gparam ('struct K' under Map[K, V]) failed
      to lower ("the method instance of 'Map.rehash' was not
      registered"): fn_check_g's owner-gparam graft ran during
      INSTANCE RE-CHECKS too, and ty_gparamize re-minted the
      substituted concrete targ App('K') into a free Var — the
      receiver's owner args unbound, the nested registration
      suppressed (string targs ride Str; renamed targs miss the
      gnames table — only the same-named bare App fell through;
      rung 3's residual shape). The graft now runs at the abstract
      check alone (an A8 tvar clone seats its own gparams through
      f.gparams). Witnesses: the fixture green both roads; boot
      suites whole (lang 183, diag 310, std 46); the re-host
      floor 42/43 through self (the one red is dyn_assign's
      PRE-EXISTING fuel exhaustion at the default 2^32 budget —
      cache-warmth-sensitive, byte-identical behavior pre/post
      fix, see below); typarity 225/225 byte-identical;
      battery_ckcache 18/18; fmt fixpoint on every touched file.
      A MEASUREMENT CLARIFIED IN FLIGHT (no action): a standalone
      `rho-self test` of dyn_assign WITHOUT the gate's ambient
      RHO_FUEL exhausts the default 2^32 — the outer interpreted
      self-compile grew past it. This is the fuel law's own shape,
      not a defect: the gate exports RHO_FUEL=2^36 for every
      interpreted leg (the session-60 law), the fixture's own
      // fuel: pin cannot reach the OUTER budget by design, and a
      bare standalone run starving is the lever's meaning. The
      floor row holds under the gate.
      OPEN: row 7's executable C-ownership pins ride D2's fixtures.]
      [THE DECISIONS EXECUTED (2026-11-14, session 160) — the
      value/view audit closed on the RFC's own composed
      recommendation (candidate B): rows 1/2/3/5/6/8 RETAIN with
      their additive paths named in the decision table
      (docs/design/value-model.md — now the DECISION record, not
      a draft), row 4 ACCEPT the SNAPSHOT IMPLEMENTED AND LANDED
      in the same window: §26-5 (builtins satisfy Clone natively
      — x.clone() on the copy classes routes to the value copy;
      both compilers' satisfaction consults + call intercepts +
      emit seats), Map/HashSet grow the Clone bound (the
      registered in-window breaking change; string/scalar keys
      pay nothing through the native consult), put stores
      k.clone() and every key-returning seat (keys/entries/each,
      the set's items/each) clones on the way out. The hole's pin
      FLIPPED with the decision (vm_map_key_hole_test documents
      the snapshot: original-shape has true, keys()-mutation get
      10); the positive law pinned by vm_map_snapshot_test (all
      key-returning seats + the set seats + the transitive bound
      + the unchanged string map), the consult by
      clone_builtin_test, the named refusal by diag's
      map_key_clone_bound_test. THE FLIGHT'S OWN FIND, healed in
      the same commit: a PLAIN impl method's `-> Self` ret on a
      match-arm-bound payload inside another impl body came back
      RAW on boot's method lane ("payload 1 of 'Chain' must be
      'Box', got 'Self'" — pre-existing, minimized to a custom
      trait; the self road's ret seat already carried the law,
      F3's SYM_NONE entry; 00e66da is the associated lane's
      twin). The pick now substitutes a non-generic method's
      SelfT ret with the receiver's type (ck_subst_ret's early
      return bypassed the substitution for the gparam-less
      shape); pinned by selfret_match_test (both roads).
      Witnesses: suites 658/658 (+4 rows: the snapshot pair, the
      builtin-clone pin, the SelfT repro, the diag refusal);
      selftest 2342/0; the native65/66/67 fixtures carry their
      hand-written Clone impls (66's cycle panic unchanged — put
      hashes before it stores). Row 10's migration audit was
      executed at decision time (the fixture flip + the three
      hash-engine inserts, exactly as measured).]

## Wave A — the front-end window (one boot+self window, ONE canary re-pin, one parity sweep; every row docs-first, then both compilers)

- [x] **A1 (0.4.0) — `where` + PER-PARAMETER BOUNDS + SUPERTRAITS**:
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **A2 (0.4.0) — `if let` / `while let` / `let .. else`**: the
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **A3 (0.4.0) — FOR-HEAD PATTERNS**: `for` takes exactly one
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **A4 (0.4.0) — STRUCT-LITERAL INIT SHORTHAND**: the pattern
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **A5 (0.4.0) — THE CLOSED RANGE `a..=b`**: ranges exist only
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **A6 (0.4.0) — `type Alias = T;`**: the one missing naming
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **A7 (0.4.0) — SHORT CLOSURES `|x| e`**: added now or never
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **A8 (0.4.0) — `Debug` + `{:?}`**: the second printing
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
## Wave B — the error model

- [x] **B1 (0.4.0) — `From` + `Error` + THE `?` RING**: `trait
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **B2 (0.4.0) — THE Option/Result METHOD GROUP** (the
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **B3 (0.4.0) — THE main PROTOCOL, LANDED**: W.0.4.0c's
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
## Wave C — the breaking cleanup (one migration commit, no compat layer)

- [x] **C1 (0.4.0) — THE Map REORDER + THE WHOLE-TREE MIGRATION**:
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **C2 (0.4.0) — THE ITERATOR OLD-FORM ZEROING**: §30 reshaped
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
## Wave D — the register's own tail (items 4 closes here; item 3's execution is in flight and lands under its own slices)

- [x] **D1 (0.4.0) — `dyn Trait` + THE NAMED-ARGUMENT SEAT**:
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [ ] **D2 (0.4.0, RELEASE-BLOCKING) — `#[repr(C)]` + THE NATIVE C LANE**: §31's
      execution is in flight under its own slices (the attribute
      grammar, the field law, the FFI lanes) and lands with its
      own witnesses; what this row ADDS is the lane W.ffi-native
      owns — dlopen/dlsym/dlclose seats, `extern "C"`, and the
      varargs tail. The original acceptance STARTS with a fixture
      calling libsystem's strlen AND a C-compiled helper
      dylib on the mac and linux rows; every unmappable C type
      refuses BY NAME. THE COMPLETE CONTRACT adds stable C-symbol
      exports, static/dynamic linking, callbacks/reentrancy, ownership
      and allocator pairing, runtime init/shutdown, generated headers/
      bindings, package/link metadata, and the no-panic-across-C law.
      Existing extern/`--export` behavior stays compatible; new grammar
      registers before the syntax close. Acceptance grows to a real
      SQLite-or-zlib consumer, a rho dynamic library consumed by C AND
      one of Rust/Go, callback/buffer/sanitizer rows, and the
      cross-target compatibility matrix. D2a–D2f and the vertical
      proofs live in [`docs/design/interoperability.md`](../design/interoperability.md).
      Witnesses: both compilers whole; parity legs 10/11/13 compare
      every new language form's tokens, AST, and types.
      [the landed slices' records moved VERBATIM to
      [`2026-11-14--11-18-d2-lane-records.md`](../status-log/2026-11-14--11-18-d2-lane-records.md)
      at the 2026-11-18 soft-cap cut (the register rode the D3
      guard's 1,400 soft cap; D2b cuts 1-9b + D2c cuts 1-4
      live there, ids and pins untouched — `grep -rn '<id>' docs/`
      still resolves); cut 10's record — the OPEN carrier — stays
      live here:
      [D2b CUT 10 LANDED (2026-11-18, session 170) — THE
      UNSIGNED REBASE ROW: a width-8 UNSIGNED row's patched word
      holds an ABSOLUTE seat, and it owes dyld's rebase stream
      exactly as the prebound slots do — probe-pinned both ways
      (`static void* gp = &cell` rides __DATA as UNSIGNED length
      3, and ld's own -no_fixup_chains link emits one
      pointer-type rebase per such word; narrower UNSIGNED rows
      are constants, never addresses — they stay content).
      apply_relocs grew the `reb` out-vec, LinkBands.rebase
      carries the cells dbase-relative, and the merge threads
      them into the writer's stream; THE TEXT-ABSOLUTE LAW
      refuses a width-8 UNSIGNED in a __TEXT section by name
      (dyld cannot slide an r-x page; the host toolchain never
      writes the form — even `const` pointers seat in
      __DATA,__const). TWO LATENT DEFECTS the row's first exec
      flight found and healed: THE TAIL-FIT SEAT LAW — __sdat
      previously seated a whole page past the GOT slots, and
      the first NON-EMPTY-BAND exec left __LINKEDIT at an
      UNALIGNED vmaddr with __DATA's tail page shared between
      two segments' protections (the kernel SIGKILLed the
      image; the battery rows only parse, and the smoke's
      archive had carried no data section, so the seat had
      never flown) — the heal seats __sdat in the GOT page's
      TAIL at align8 past the extern slots, __DATA stays ONE
      page whole, a band past the tail refuses by name (the
      page-growth row owns the overflow), and BandSeats'
      st_data_at answers the driver's run-2 data base; and THE
      N_VALUE LAW — resolve_syms added the nlist row's RAW
      value, but n_value is the symbol's address in the
      OBJECT's own address space with the section's addr field
      riding under it (text fixtures passed by coincidence —
      clang seats __text at addr 0; the first data-symbol
      fixture measured the section's base added TWICE and the
      deref walked off the band). E2E: native130's stat_ptr
      answers through the archive's own pointer word (ASLR
      live, five runs green) beside the stat_twice branch and
      the getpid bind. Batteries: the cut's engine + bands +
      merge rows (battery_macho_static 3/3, _w 7/7 — cut 9's
      row re-pinned on the tail seat), battery_macho 31/31 +
      dylib 6/6 whole (every writer change guarded by
      st_data_len > 0 — the historical roads byte-identical);
      self canary byte-identical; fmt fixpoint. OPEN in D2b:
      multiple --static containers, the linux rows (the
      pending linux box).]
      [D2b CUT 11 LANDED (2026-11-18, session 170) — MULTIPLE
      --static CONTAINERS: N rows answer as ONE merged Archive
      (the container concat — the containers' BYTES concatenate
      with every member offset and table row re-based by its
      file's prefix, so the single-archive law below rides
      whole). THE ORDER LAW: the containers walk in command
      order and the FIRST row answers a name — a duplicate
      definition in a later container never pulls through its
      own debt (the lazy-pull semantics), but a later member
      PULLED for another symbol still collides with the first's
      seat and the duplicate law refuses by name (ld's own
      behavior — archives never auto-dedup; the [A,B]-builds /
      [B,A]-refuses pair is the law's two halves). THE INDEXED
      LAW: an unindexed container refuses by name whatever
      rides beside it (the debts it looks like it answers would
      silently fall to dyld). The Archive struct grew its PARSED
      table seat (filled at read; the deferred symdef parse
      selection used to own — a corrupt table now refuses AT
      THE READ, same text; the merged container's table rides
      the same seat). E2E: the smoke's static leg compiles TWO
      C containers (native130_stat.c + the new native130_ptr.c
      — the pointer row rides its own archive), the two-row
      build answers through both, ASLR live, both orders; a
      non-archive --static row refuses whole. Batteries: the
      concat's order/duplicate/indexed rows (static_w 8/8; the
      reader's symdef-refusal row re-seated on the read-side
      parse), static 3/3 + macho 31/31 + dylib 6/6; the full
      D2-lane smoke green. OPEN in D2b: the linux rows (the
      pending linux box).]
      [D2d CUT 2 LANDED (2026-11-18, session 171) — THE BOUNDED
      RESOLVER: cut 1's registered defect closed — the walk's
      hit rule lent the LAST symtab row's name to any frame
      ABOVE the image (dyld's shared-cache frames printed as
      rt.btw+0x96170690) and the export thunk's band (the
      driver's append past the symtab) carried no row at all.
      THE END ROW: the module emitters seat one synthetic LAST
      row whose delta names the text extent's own end (patched
      at finish — the module buffer's end on every plain road;
      the dylib road re-patches past the band), nlen zero, the
      row never prints; THE INDEX LAW: rt_frame parks the
      winning index (x19 arm64, rcx amd64 — both dead through
      the scan) and a hit on the last row refuses to ?? — a
      foreign frame can never borrow a name, ISA-uniform; THE
      THUNK ROWS: the mac arm64 emitter seats one row per
      export ("rho_boom.thunk") with PRE-ZEROED deltas (the D2b
      stub law's own shape — the fork road never carries the
      dylib, so the par seats pass none) and the ANCHOR MARKER
      rides the syms channel; the driver patches the thunk
      deltas + the end row at the band's base, the count read
      from the table's own head. E2E: native131's trace now
      reads Option.get → rho_boom → rho_boom.thunk+0xc → ?? →
      ?? — every row a true name or an honest refusal (the
      smoke refuses any printed offset past seven hex digits,
      the phantom's own shape); panicbt walks TWELVE named
      frames to main on THREE roads (mac exe, ELF amd64, ELF
      arm64 under docker — the amd64 resolver's first live
      flight of the law) with the foreign tail refusing. The
      static road's archive frames refuse whole — their code
      rides past the module end and they are C fns, honestly
      unnamed. Batteries: the symtab row re-pinned on the end
      row (cnt 8→9, the ninth delta == the buffer's own end,
      nlen zero) + the module-length re-pins (amd64 1059→1087,
      arm64 979→1007 — the END row's 12 + the resolver's own 16
      instruction bytes; the full gate's first flight caught the
      panic-lane builder's own length pins — v2's two arm64
      fixtures 616→632/608→624 and v3's two amd64 rows
      580→596/679→695, the same 16). THE SIZE-LAW REPAYMENT:
      driver/native.rho stood past 2,000 at the cut — the
      export thunk
      band + the symtab patch seats moved WHOLE to driver/
      native_hdr.rho as dylib_thunk_band (the file's own seam
      rhythm; the bodies verbatim, one pure seam, push_w32's
      import retired with them).]
      [D2d CUT 1 LANDED (2026-11-18, session 170) — THE PANIC
      BOUNDARY: a panic inside a dylib export is the trap
      seats' DEFINED DEATH — the host process dies with the
      panic text and its BACKTRACE (the runtime's own print
      law rides the library; no signal handler installs from
      one — D2c cut 2's law holds), every row before the panic
      answered, and NOTHING crosses the boundary back. E2E:
      native131 — rho_ok proves the runtime live, rho_boom's
      bounds panic (the unwrap-on-empty law, a defined panic)
      kills the consumer with rc=101, the text + backtrace on
      stderr (the trace names the panic site and the export —
      Option.get, then rho_boom), the UNREACHABLE row after
      the call never runs; deterministic across runs (the
      smoke's leg 5). The leg's first flight FOUND the
      resolver's foreign-frame defect, REGISTERED as cut 2:
      the walk's last-row hit has NO upper bound, so a
      foreign frame above the image (dyld's) mis-names as
      rt.btw+<gigantic-offset>, and the export thunk's own
      band (appended past the symtab by the driver) carries
      no symtab row at all — cut 2 seats the bounded
      resolver + the thunk rows.]
      [D2c CUT 4 LANDED (2026-11-15, session 163's third wind)
      — EXTERNS INSIDE THE DYLIB — the full record moved verbatim to
      [the D2 lane archive](../status-log/2026-11-14--11-18-d2-lane-records.md)
      at the 2026-11-19 soft-cap cut; OPEN in D2c: the linux rows
      (the pending linux box).]

## Wave E — the native close (boot untouched by design; the wasm road is the oracle)

- [x] **E1 (0.4.0) — THE native91 REMAINDER**: time.now /
      rand.seed_from_os / wasi fd_stat·fd_size·poll_read /
      fs metadata·rename·remove·seek·tell / read_dir on BOTH
      linux roads — every cell the reach map refuses today,
      following the argv/environ/read_dir pattern the 0.3.x cuts
      already proved (native105/106/113/114 and their gate
      legs). Acceptance: each seat's E2E fixture + leg; the
      reach map cell flips in the same commit.
      [E1's LINUX SEATS, CUT 1 LANDED (2026-11-19, session 171)
      — THE CLOCK + THE OS SEED: the two anchors answer through
      the REAL syscalls on both linux roads. THE INTERCEPTION:
      clock_time_get/random_get's extern calls rewrite to
      k.clock_get/k.rand_get at the native LOWER (the env seat's
      own pattern — the args ride their seats whole; the clock's
      precision middle moves to the syscall's tp seat in the
      leaf), roads 1/2 alone; the mac road refuses the class BY
      NAME (the raw-svc wall — session 150's register stands:
      every E1 mac seat rides struct-writing syscalls into the
      same child memory). THE LEAVES: clock_gettime (113 arm64 /
      228 amd64, the mov rsi,rdx tp seat probe-pinned) and
      getrandom (278 / 318, flags ZEROED — garbage must never
      become GRND_*), each its own conditional link (the
      wants twins: driver + the Wants collector + the par_link
      guard chain). THE RC LAW, strace-found on the row's first
      flight: the raw getrandom answers the byte COUNT (8) while
      the anchor's std expects the WASI lane's 0-success — the
      leaf normalizes (a compare-and-branch past a zeroing mov;
      a positive count lands 0, a negative errno rides through,
      the caller's rc != 0 names it). E2E: native132 — the clock's sanity window
      (1.7e9..4e9) + wall-monotonicity + two os draws never
      colliding, both ELF roads under docker; the smoke pins the
      mac refusal by name. The reach map: time.now and
      rand.seed_from_os leave native91r's refusal table for the
      linux roads (fd_stat/fs.exists still refuse — the E1
      remainder's own rows); the wasm road untouched (the
      anchors stay host imports there).]
      [E1's LINUX SEATS, CUT 2 LANDED (2026-11-19, session 172)
      — THE STAT FAMILY: wasi.fd_stat·fd_size and the fs
      metadata family WHOLE (metadata/exists/is_dir/is_file/
      size — one path row, five seats) answer through the real
      syscalls on both linux roads. THE INTERCEPTION EXTENDED:
      fd_fdstat_get/fd_filestat_get/path_filestat_get rewrite
      to k.fd_stat/k.fd_size/k.path_stat at the native lower,
      the args riding their seats whole (the path leaf ignores
      the fd/flags/len lanes — std's len+1 zero tail IS the
      C-string law the io_open leafs already ride). THE STACK
      SCRATCH LAW: the raw struct stat is 128 bytes (asm-generic
      arm64) / 144 (amd64) while std's cells are 32/72 — the
      leaf owns a sub-sp,#128 frame (sub rsp rides the IMM32
      form: the imm8 helper is SIGNED, 128 wraps to -128 and
      ADDS — probe-found before it flew), the caller's cell
      never sees a raw word. THE MAPPING: st_mode's S_IFMT
      nibble (>>12) becomes the preview1 filetype (8→reg 4,
      4→dir 3, 2→chr 2, else unknown 0) into the WASI cells
      (fdstat kind@0; filestat kind@16/nlink@24/size@32 — the
      asm-generic nlink is u32@20, the W load zero-extends;
      amd64's is the full u64@16). THE RC LAW: raw 0/-errno IS
      the errno convention the anchors test — the rc rides home
      untouched (amd64 parks it in r8d across the mapping; rax
      carries the mode read mid-map). The ABI facts
      kernel-UAPI-pinned (asm-generic stat.h + unistd.h, x86
      stat.h, syscall_64.tbl: fstat 80/5, newfstatat 79/262,
      st_mode@16/@24, st_size@48 both, AT_FDCWD -100), every
      leaf encoding host-assembler-pinned (two probe rounds).
      E2E: native133 — stdin under </dev/null is a chardev, a
      bad fd refuses (the errno row), /dev/null's size answers
      0, / is a dir, /etc/hostname a reg with bytes, the
      missing path answers false — BOTH ELF roads under docker
      green on the FIRST FLIGHT; the mac road refuses the class
      by name (the register's wall); the wasm road keeps its
      host imports. The reach map: fd_stat/fd_size and the
      metadata family leave the refusal table for the linux
      roads; native91r re-seated on the path_write class
      (fs.rename/fs.remove) with the refusal message pinned
      verbatim; the E1 remainder: wasi.poll_read, fs
      rename/remove/seek/tell, read_dir — and every mac seat
      (the raw-svc root). The INC_VTAG re-key law repaid with
      the cut (cut 1's landing had left the tag drifted);
      v6 36/36 whole; the canary byte-identical.]
      [E1's LINUX SEATS, CUT 3 LANDED (2026-11-19, session 172)
      — THE WRITE FAMILY + THE SEEK PAIR: fs.rename/remove/
      remove_file/remove_dir and fs.seek/tell answer through the
      real renameat/unlinkat/lseek syscalls on both linux roads
      (38/264 renameat, 35/263 unlinkat, 62/8 lseek — the same
      kernel-UAPI pins). THE ARGS RIDE WHOLE: the path leaves
      ignore the fd/len lanes; lseek takes fd_seek's four args
      with NO WHENCE REMAP (the WASI table IS POSIX's — 0 SET/
      1 CUR/2 END, append_file's own proved idiom). THE
      OFFSET-PARK LAW: the raw lseek answers the new OFFSET in
      the return lane (errors negative) — the offset parks at
      the out cell FIRST, then the sign test lands rc 0 on
      success while a negative errno keeps riding; amd64's twin
      parks the out cell in r9 BEFORE the syscall (THE RCX LAW —
      SYSCALL CLOBBERS RCX with the return address). THE RMDIR
      FLAGS LAW: unlinkat's AT_REMOVEDIR seat (0x200) is proven
      by its REFUSAL row — remove_dir on an existing file must
      answer Err AND leave the file (a degraded flag row would
      unlink it and answer Ok). ONE BODY, ONE SEAM: the unlink
      pair shares its leaf, the flags the only difference. THE
      FIRST FLIGHT'S FIND (amd64, healed in the landing): mov
      r9,rsi's modrm carries the SOURCE in the reg field (49 89
      F1) — the first draft read it backwards (CE) and the road
      died at its first tell. E2E: native134 — the seek pair on
      /dev/null (tell CUR, seek SET, the bad-fd -1 rows), the
      write matrix (write/rename/exists both ways/rename-missing
      refuses/remove/remove-again refuses), the RMDIR row; both
      ELF roads under docker green. THE CUT'S OWN DISCOVERY,
      REGISTERED AS CUT 4 (the open family): fs.append_file —
      and every fs-layer open — rides path_open, which has NO
      native seat (only the prelude's io_open does); the lseek
      END row and append_file's E2E ride that cut. The reach
      map: rename/remove/seek/tell leave the linux refusal
      table; native91r re-seated on wasi.poll_read alone (its
      poll_oneoff window) with the message pin verbatim; read_dir
      HAD answered since the 0.3.x getdents transform (the row's
      own list was stale there — corrected). The mac road
      refuses the widened class by name. Witnesses: the E1 row
      12 builds green, the 9c-3 pair 2/2, the tier-B sweep
      clean, the canary byte-identical, the smoke's write-family
      legs.]
      [E1's LINUX SEATS, CUT 4 REGISTERED — THE OPEN FAMILY,
      BLOCKED BY THE STAGED-ARG DEFECT (2026-11-19, session
      172): path_open would seat as k.path_open (openat 56/257)
      with THE FLAG MAP — the preview1 bits onto POSIX's one at
      a time (oflags bit0 CREAT->0x40, bit1 DIRECTORY->0x10000,
      bit2 EXCL->0x80, bit3 TRUNC->0x200; fdflags bit0 APPEND->
      0x400; rights bit6 fd_write -> O_WRONLY; mode 0o666) and
      THE OUT LAW (the raw rc IS the fd — the sign lane routes:
      a negative errno rides home, the fd stores to the out
      cell as u32, rc lands 0). THE DESIGN IS PROVEN ON ARM64:
      both leaf forms answered green E2E whole (append_file
      whole, the END-law two-append readback "abcde"). TWO
      LEAF-SIDE FINDS, probe-pinned before the revert: THE
      AAPCS NINTH-ARG LAW (gdb-caught: args 1-8 ride x0-x7, the
      ninth rides the caller's stack at [sp] — x8 is the
      INDIRECT-RESULT register, never an arg seat; the first
      draft read x8 and SEGVed), and THE 89 /r DIRECTION LAW
      (twice-bitten: the REG field carries the SOURCE, the RM
      the DESTINATION, and only the rm's extension rides REX.B —
      mov r9,rsi = 49 89 F1; mov r11d,esi = 41 89 F3; mov
      r10d,ecx = 41 89 CA; a 44 REX drags r14/r9 in through the
      R lane). THE BLOCKING DEFECT — THE AMD64 STAGED-ARG
      STAGER: under register pressure the call site seats WRONG
      VREGS into the intercepted call's arg seats — the
      nine-arg form's stack lane gave arg9 (the out cell) the
      PATH BUFFER's pointer (the leaf stored the fd into the
      path's bytes — writable, no fault — std's zeroed cell
      answered fd=0 and the append wrote to STDIN: the
      "size-wrong: 0" witness, the file existing but empty);
      the five-arg repack (the clock leaf's adaptation law,
      every seat a register) STILL mis-staged — arg5 received a
      small integer/the slice ptr while ARM64 answered the same
      repack green. The repro ladder: single-append passes
      (11 fns), two-append passes, append+fs.size fails (27
      fns — open_raw out-of-line under pressure). The cure owns
      the amd64 isel's call-arg stager (the SA stack-args lane
      and the seat assignment); the row re-opens with it.] [Session 172's closing forensic, refining the defect's
      shape: the amd64 stager is THROUGH-MEMORY (every Call's
      args park into frame slots; the argregs load from memory
      — the slot_needs pre-pass at amd64_isel 340-410, the
      loads' emit in the call walk) and the failing call sites'
      LOADS are slot-faithful in the disasm — the wrong vregs
      ride the margs at the IR LEVEL already (the interception's
      materialize of a SUBSET of a wider extern's args, or the
      vreg numbering under the double staging around the
      srelease, are the live suspects; 4-arg and in-order 5-arg
      intercepted calls pass — k.ppoll and k.path_stat green).
      The next session's first probe: an IR dump of open_raw's
      intercepted call.] [ROOT-CAUSED at the byte level (session 172's second wind,
      the probe ladder): the IR is correct pre-isel and through
      every pass; the isel's seat walk seats the five args
      right (61/2/56/3/65 at gi 0-4, all scalar); the slots are
      distinct (4/2/1/3/6) with NO reuse overlap; the homes are
      sane (%61 rdx, %56 rax, %65 rsi) — THE DEFECT IS AN
      UNDECLARED SCRATCH CLOBBER: the slot_get/lane-extraction
      emission (the mov -0xa0,%r10; mov %r10,%rsi; movslq
      %r10d,%rsi chain) writes RSI without the allocation
      knowing, between %65's def and its park — the park's
      mov %rsi,-0x38 stores THE PATH POINTER into %65's slot,
      arg5 loads it, and the leaf writes the fd into the path's
      bytes (the runtime witness whole). The cure: route the
      lane-extraction emission's scratch through a declared
      never-allocated register (the r10/r11 pm scratches) — the
      next session's first hour; the probe method (the
      seat/slot/overlap/home eprintf ladder + a cache-busted
      worktree build) is the template.] [SECOND REFINEMENT (the probe ladder's last rung): the
      emissions are all legal PER-POSITION (slot_park writes
      only the dst's mapped home; the scratch registers are the
      declared r10/r11/xmm14/xmm15) and the srelease's own
      park/reload of the live trio is correct in the bytes —
      the movsxd that lands the PATH's lane in rsi is %61's OWN
      def writing its home-at-that-position. The defect is the
      HOME MAP'S LIFETIME BOOKKEEPING: the linear scan hands rsi
      from %61's def (%61 lives to the call) to %65's def —
      the interval bookkeeping around the retain/slot_get/
      release trio (two lane extractions with their rc pairs
      between defs and the call) records one of the two as
      ended early, so the second def writes rsi believing it
      free while the first's consumer still expects it — OR the
      use-extension at the intercepted call's position misses
      one of them. The next session's probe: dump the interval
      table (ivs) for %61/%65 alongside the home map at both
      defs — the disagreement names the scan's bug in one
      look.] [THE BYTE-LEVEL WITNESS (the probe ladder's final rung,
      session 172's close): in the failing binary's open_raw,
      %65's def lands rsi (movslq through r10 at 0x401de1); the
      sretain call's park stores the live trio+rdi but its
      RELOAD set (0x401e07-0f) restores only rax/rdx/rdi — RSI
      IS MISSING FROM THE RELOAD; the sretain-result parking
      chain then OVERWRITES rsi (0x401e24: mov
      -0xa0,%r10; mov %r10,%rsi) — and %65 is never re-seated
      in rsi before the next call's park trusts it. The defect
      is the CALL RELOAD SET'S COMPLETENESS (the park stored a
      home the reload omitted — an interval/park-set mismatch
      on one vreg under the retain/slot_get/release trio), and
      the one-look probe is now: diff the park set vs the
      reload set at every k.* call in the walk — the vreg whose
      home is stored but never reloaded IS the bug's name.] [CUT 3's LATENT REGRESSION, found by session 172's closing
      whole-battery run and healed in the same session: the
      road-3 refusal fired inside the loader-probe shims' dead
      bodies (native_unlink et al. — wasm-only, pruned before
      the isel) at the LOWER, before the pruning; THE SHIM
      EXEMPTION now skips the refusal for a call whose
      enclosing fn's name-tail starts "native_" — the shim's
      call lowers plain, live call sites keep the named
      refusal. The env/args/exec anchor rows (native103/113/
      114) are green again; native134 gains the
      rename-onto-existing row and drops the unpinnable
      negative-seek row (the /dev/null noop_llseek note).]
      [E1's LINUX SEATS, CUT 5 LANDED (2026-11-19, session 172)
      — THE POLL WINDOW: wasi.poll_read answers through the
      real ppoll syscall (73 arm64 / 271 amd64) on both linux
      roads — THE NONBLOCKING LAW: the leaf polls with a ZERO
      timespec (the interpreted shim's own timeout-0 law; std's
      timeout_ns param is dead in the wasm lane too — the
      subscription carries no clock row). THE SIGSETSIZE LAW,
      flight-found on both roads: sys_ppoll demands
      sizeof(sigset_t)==8 on its FIFTH seat even under a NULL
      mask (arm64's x4=0 answered EINVAL; amd64's r8 held
      caller garbage until the seat landed). THE POLLNVAL LAW:
      poll never FAILS a bad fd — it marks the revents word;
      the WASI lane answers rc=EBADF there, so the leaf tests
      the 0x20 bit at the pollfd's revents seat ([sp+6]) and
      answers 8. THE CELL LAW: rc>0 — nout lands 1 and the
      event's errno seat zeroes; rc 0 — std's own zeroed cells
      answer the timeout row; a negative errno rides home. THREE
      LEAF-SIDE TRAPS the flights caught: the mov-x0-sp form
      (the register form's 31 reads XZR — only the ADD-immediate
      form reads SP, the stat leaves' own law), the B8+rd lane
      (esi is SIX — an r=1 landed ecx), and the C7 /0 id
      immediate width (imm32 is FOUR bytes — the first draft's
      zero quartets decoded as add [rax],al and SEGVed). THE
      STALE-CACHE LAW: same-source rebuilds serve stale
      artifacts after compiler edits until the INC_VTAG re-keys
      — re-key before re-flights. E2E: native136 — /dev/null
      under </dev/null answers READY (1), the bad fd answers -1
      through the POLLNVAL row — both ELF roads under docker
      green. The reach map: poll_read leaves the linux refusal
      table; the E1 linux remainder is THE OPEN FAMILY ALONE
      (cut 4, registered-blocked); native91r re-seated on
      append_file (path_open's refusal) with the message pin
      verbatim; the mac road refuses every E1 class by name.
      Witnesses: the three E1 rows green, the 9c-3 pair 2/2,
      the canary byte-identical, the tier-B sweep clean, the
      smoke's poll legs.]
      [E1's LINUX SEATS, CUT 4 LANDED (2026-11-19, session 173)
      — THE OPEN FAMILY, AND THE ROW CLOSED: every fs-layer
      open answers through the real openat (56 arm64 / 257
      amd64) on both linux roads — THE REPACK (the lower's
      five-register form: path, oflags, rights, fdflags, the
      out cell — the extern's ninth arg never rides the stack
      lane; the clock leaf's adaptation law), THE FLAG MAP
      (oflags bit0 CREAT->0x40, bit1 DIRECTORY->0x10000, bit2
      EXCL->0x80, bit3 TRUNC->0x200; fdflags bit0 APPEND->
      0x400; rights bit6 fd_write -> O_WRONLY; mode 0o666),
      and THE OUT LAW (the raw rc IS the fd: a negative errno
      rides home — the anchor tests rc != 0 — else the fd
      stores to the out cell as u32 and rc lands 0). TWO
      LEAF-SIDE LAWS the flights caught, and BOTH masqueraded
      as THE REGISTERED STAGED-ARG STAGER DEFECT — the probe
      ladder's whole arc (IR-correct, passes-preserve,
      seats-right, slots-distinct, homes-sane, bytes-legal,
      the reload-set suspicion) chased a COMPILER defect that
      never existed: the stager was innocent on every rung.
      THE ACCUMULATOR-ORDER LAW (first flight): the rights bit
      must park in r8d BEFORE the flags accumulator's xor —
      the first draft computed O_WRONLY into edx and the xor
      wiped it (a read-only CREAT open; the write failed EBADF
      — "size-wrong: 0", the file existing but empty). THE R9
      SOURCE LAW (the true root, second flight, disasm-pinned
      at the leaf): the out cell rides r8 — the FIFTH repacked
      seat — but the leaf's first park pinned mov r9,rcx (49
      89 C9), seating FDFLAGS (the fourth) into the store
      register; the leaf wrote the fd to the address 4 and
      SEGV'd on EVERY open (even the single-append shape that
      predated the pressure ladder), while the real out cell
      in r8 was overwritten by the rights park. The pinned
      bytes: mov r9,r8 = 4D 89 C1 (REX.R extends the reg lane,
      REX.B the rm's — the 89 /r direction law's full form);
      the arm64 twin's mov x9,x4 was right all along. THE
      METHOD NOTE (the ladder's own repayment): the one-look
      probe that names this class is the DISASM OF THE LEAF
      ITSELF against its comment's claimed seats — a
      hand-emitted leaf is outside every compiler invariant,
      and its registers must be re-derived from the ABI, not
      trusted from the draft; the three docs-only forensic
      commits (9d5d3ed/c618c37/7bd563b) stay as the register's
      record of the chase. THE STALE-CACHE LAW re-applied
      (re-key before re-flights). E2E: native135 — append_file
      WHOLE (open CREAT|write, seek END, write) twice, the
      readback "abcde" (THE END LAW'S own proof — a SET slip
      would read "dec"), the size row, the open-refusal row (a
      missing parent dir answers the open's own Err) — both
      ELF roads under docker green, plus the minimal ladder
      (single append, append+size) green on amd64 after the
      fix. The reach map: THE E1 LINUX REMAINDER IS EMPTY —
      every cell the row named has flipped (cut 1 the clock +
      os seed, cut 2 the stat family, cut 3 the write family +
      seek pair, cut 4 the open family, cut 5 the poll window,
      read_dir via the 0.3.x transform); native91r re-seated
      as THE CLOSURE PIN (the program that refused yesterday
      builds green on both linux roads; the mac road's named
      refusal rides the battery's flipped 9c-3 row); the mac
      road still refuses every E1 class by name (the raw-svc
      wall, its own register below). Witnesses: the five E1
      rows green, 9c-3 green+mac-refused, the canary
      byte-identical, the smoke's e1o legs. E1's ROW CLOSES
      HERE (the linux scope was the row's whole scope).]
      [BLOCKED ON THE MAC ROAD, registered 2026-11-11 (session
      150): the time.now seat flew whole through the anchor +
      k.clock_get pattern (every rt lane, the allow-lists, the
      wants twins — then reverted clean), and its mac E2E met a
      kernel-behavior wall: raw `svc 0x2000074` (gettimeofday,
      SDK-confirmed, lldb-verified at the instruction) inside a
      native child answers rc=0 with a FIRST lane that advances
      at exactly 1e6/s (a µs-rate counter ≈359 days deep, NOT
      wall secs) while the second lane carries true wall usecs;
      the same raw svc in a plain C process (heap or mmap'd
      cell) answers true wall (secs, usecs). libc's syscall()
      shim agrees with the plain-process reads, not the child's.
      Stack/static C cells SEGV where heap cells answer — the
      pattern is address-region-shaped but the mechanism is
      unidentified (no dtrace on this SIP host; -no_pie is
      refused on arm64 so the non-PIE hypothesis is untestable).
      Every E1 mac seat rides struct-writing syscalls into the
      same child memory, so the row waits on this root — the
      linux roads' seats (asm-generic numbers, real there) can
      land once the pending linux box seats their E2E.]
- [ ] **E2 (0.4.0) — NATIVE THREADS + THE SYNCHRONIZATION
      SURFACE**: thread_spawn/join on the native roads (the
      wasm-threads profile keeps its own lane), and
      `Mutex[T]`/`RwLock[T]`/`Channel[T]` as std types with ONE
      api shape on every road; the allocator lock's native seat
      completes (the rt files' "single-threaded child" comments
      retire with it). Acceptance: concurrent fixtures per road;
      the `// concurrent:` protocol extended to the native
      lanes; the §27 profile table amended.
      [DESIGN REGISTERED (session 158, 2026-11-13, docs-first):
      [`docs/design/sync.md`](../design/sync.md) owns the std
      surface — the SCOPED-CLOSURE law (Mutex.with/RwLock.read/
      write take fn(mut T) -> R; no manual lock/unlock pairs —
      a leaked pair is a silent deadlock class a borrowless
      language cannot police), the bounded MPMC Channel with the
      total closed law (send false / recv None after close),
      and the ONE language seat the wrappers need: the FUTEX on
      Atomic (a.wait(expect) -> bool + a.notify_all(), §27-2's
      additive method pair mapping to the join protocol's own
      kernel tails on wasm and the futex syscalls on native; a
      capability-less road refuses at BUILD by name — a wait on
      a single-threaded road is a deadlock by construction).
      Not law until the owning rows land; the acceptance table
      rides the design.]
      [E2 NATIVE CUT 1 LANDED (2026-11-15, session 164) —
      THE ATOMIC LANE (arm64 mac, the LSE forms): the §27-2 rmw
      family — new/load/store/fetch_add/fetch_sub/cas, both
      widths — seats on the mac road. The lower's native arm
      unlocks the family ALONE (the futex pair keeps its named
      build refusal — the wait/notify tail is the pthread cut's
      own row; Shared and spawn keep theirs — spawn answers the
      D19 runtime trap as §27-5 designs). The isel maps the
      family to single-instruction LSE words PINNED against the
      system assembler (LDAR/STLR the acquire/release pair —
      wasm's seqcst mapping, the wasmtime shape; LDADDAL add;
      NEG+LDADDAL sub; CASAL cas), the amd64 lane refusing by
      name (its window rides E2's linux row). TWO FLIGHT FINDS,
      both healed in the landing: THE USE LAW (the interval
      pre-pass never recorded the Atomic operands as uses, so
      the coloring handed the receiver's home to the dst and
      fetch_add faulted at address 19 — x1 held the addend, not
      the box ref; the operands now extend their intervals at
      the op, Load/Store's own law), and THE CASAL SEAT TRUTH
      (Rt is a PURE INPUT that keeps the new value; Rs keeps the
      expected on success and takes the memory's old value on
      failure — pinned by the C twin on this host, the doc-
      memory had it backwards; the expected now seats in the dst
      home so the lower's Cmp(Eq) fold reads exactly "success").
      E2E: native121 — every old-value row pinned at both widths
      (i64 X-form included), otool naming all four LSE forms;
      the futex refusal (native122) + the amd64 refusal pinned
      in the same smoke row. The self canary BYTE-IDENTICAL (the
      emission change is purely additive); fmt fixpoint seated.]
      [E2 NATIVE CUT 2 LANDED (2026-11-15, session 164) —
      THE FUTEX TAIL (the darwin ulock, raw): the §27-2
      wait/notify pair seats on the mac road as RT CALLS — the
      lower's native arm emits k.futex_wait/k.futex_wake against
      hand-emitted raw-svc bodies in the rt band (syscall 515/516
      + the 0x2000000 class; ULF_WAIT, ULF_WAKE|ULF_WAKE_ALL),
      the same on-demand seat as every other k.* family — no
      inline svc in the isel, the call discipline owns the
      caller-save law. THE FOLD IS NATIVE'S OWN: the raw kernel
      word (0 the entry mismatch — never a park; EINTR 14 a
      wake; ETIMEDOUT 60 the bound's return) folds through
      `!= 0`, NOT the wasm arm's `!= 1` — the first flight
      shipped the wasm fold and the mismatch half returned true.
      The bound is 50ms in MICROSECONDS (the kernel's unit; the
      wasm seat's ns law is that road's). All pinned
      empirically by a C twin on this host. E2E: native122 (the
      cut-1 refusal witness FLIPPED to the mismatch E2E — false
      at entry, rc 0) + native123 (the bound true within the
      50ms law, the noop notify, both svc numbers decoded by
      otool); the amd64 lane refuses by name. The wasm road
      byte-identical (the canary holds). FLIGHT FINDS: the
      allow-lists live in TWO drivers (the sequential and the
      par road — the selfcli rides the par), and the rt tables
      in both; the stale-ckcache flakiness bit twice (registered
      below).]
      [E2 NATIVE CUT 3 LANDED (2026-11-15, session 164) —
      THE ALLOCATOR LOCK: one word in the WINDOW band at
      [x27+33464] (the byte above the class heads, the gcells'
      seed default moved to 33472 to reserve it) guards
      k.alloc/k.free WHOLE — a CASAL spin acquires (cut 1's own
      seat truth), STLR xzr releases at every exit; held for
      the pop/push alone, never across user code; every
      allocation path funnels through k.alloc (buf_alloc's bl
      included). The rt files' "single-threaded child" comments
      retire with it (E2's acceptance row's own words); the rc
      words' atomicity stays REGISTERED to the concurrent wave
      (the spawn protocol's +1-move law keeps the fixtures
      safe). THE FIRST FLIGHT'S FIND: the linux bss cells
      (0x604070+) are the ELF road's own — the mac lane has no
      such segment, and the first lock seat (bss 0x604080)
      faulted at the CASAL; the window band is the mac road's
      only static home (the fix rode the same hour). The
      single-threaded behavior unchanged (every native fixture
      re-flown green); the self canary byte-identical (the
      seed's module never calls k.* — the lock's bytes are the
      kernel-bearing artifacts' own, pinned by the smoke's
      otool decode of both rt fns).]
      [E2 NATIVE CUT 4 LANDED (2026-11-15, session 165) — THE
      PTHREAD SEAT (arm64 mac): thread_spawn/join whole through
      libSystem. THE SHAPE: the entry stub stores the window
      base into __DATA's base cell (slot n_ext on the externs'
      page — the D2c cell law generalized to the exec road; the
      driver pattern-finds the stub's pre-zeroed adrp x10 + str
      pair, the writer patches it, and the push rides AFTER the
      sym shift — the marker is already in final-buffer
      coordinates while the module rows net +toff2); every
      spawned thread's TRAMPOLINE (k.thread_entry, pthread's
      start routine) reloads its x27 from that cell before any
      module code (the rt tail pushes its own marker,
      thread_base_load, through the ffi_stub_<sym> channel, and
      the writer's patch block is now MARKER-GATED on both
      roads); k.thread_spawn parks x19/x20 (the first flight
      ate the caller's x19), passes the pair as pthread's arg,
      and k.thread_join parks in pthread_join through the D2b
      stubs. THE HANDLE-TABLE LAW: darwin's pthread_t is a
      47-bit TCB pointer (0x16xx… — the first flight's "mach
      ports under 2^32" read a w-load truncated it and join
      answered ESRCH without waiting), so the full word parks
      in the window band's 64-slot table ([x27+33472, +512),
      demand-zero — the SEAT LAW's reserved band, clear of the
      walker/eq/hash seats the first flight collided with; the
      claim word at 33984 counts by LDADDAL; the 65th spawn is
      the defined panic) and spawn answers
      the SLOT — the small-i32 shape the wasm road's tid
      answers, one spawn surface both roads. THE +1 MOVE LAW:
      the carrier box ([fnaddr@+16, env@+24], BOTH lanes at
      the I64 width — the first flight's I32 stores truncated
      64-bit pointers) moves its +1s to the trampoline whole;
      the parent releases nothing (the first flight freed the
      carrier under the child's reads). FOUR FLIGHT FINDS
      healed in the landing, each pinned: the trampoline's x19
      restore read [sp,#0x100] (garbage; #0x10 is the park's
      seat), the spawn's ADRP+ADD far pair carried a wrong-base
      ADD word (add x2, X0 — the FnRef precedent's pre-zeroed
      word mis-copied), and TWO LATENT DEFECTS the E2E
      surfaced: the writer seated the UNDEFINED nlist rows
      AFTER the strtab (stroff counts them — every extern-road
      name read shifted 16*n_ext late; nm/lldb misread every
      symbol; the rows now ride inside the nlist family where
      their seat always said), and CUT 2's futex rt push rode
      UNCONDITIONALLY — every kcalls-bearing amd64/linux build
      refused whole at the rt table since cut 2 landed (the
      docker-less smoke legs had skipped the lane; caught by
      the §31 repr(C) inertness row's lane walk — the push is
      mac-gated in both drivers now), AND CUT 3'S OWN SEAT
      DEBT: the lock landed at [x27+33464] while GCELL_BASE
      stayed there — every gcell-bearing build wrote its first
      static ON the lock word and k.alloc's CASAL spun forever
      (the io suite's fixture hung at its first write; cut 3
      moved the no-gcells BUMP seed alone, not the cells' base;
      the seat law now reserves the lock, the thread table
      [33472, 33992), and seeds the gcells at 33992), AND CUT
      3'S LOCK-LEAK: k.free's class-walk exhaustion and
      span-guard exits branched past the lock release — the
      first non-class-sized free left the lock held and the
      next k.alloc spun forever (native74's stamped-walker E2E,
      hung at its third Drop's printf; every held exit now
      lands at the release). E2E: native124 (spawn +
      join park, the counter's fetch_add end state) and
      native125 (the child PRINTS through the reloaded window,
      the join fencing the line order); the otool decode pins
      both pthread binds, the LDADDAL claim, and the
      trampoline's reload pair; the non-mac roads refuse by
      name (session 166's re-flight catch: the mac-gate moved
      the refusal from the rt table's text to the isels'
      generic outside-module — both isel call doors now name
      the sync family's law, the linux arm64 twin row with it).
      The remaining E2 open rows: the
      linux threads tails, the `// concurrent:` native lanes,
      §27's table amendment, and std.sync's native E2E
      (the wrappers' futex backing rides cuts 1-2's seats).]
      [E2 NATIVE CUT 5 LANDED (2026-11-15, session 166) —
      std.sync's NATIVE E2E, part 1 (the mac lane):
      Mutex/RwLock/the Atomic flag handoff under the pthread
      seat, in the JOIN-FENCED DISCIPLINE — the row's own law.
      THE RC LAW the row seats: the rc words are plain
      (non-atomic) on every road today (wasm's kernel twin
      included — retain is a plain load+add+store), so a
      fixture never touches one struct CONCURRENTLY from two
      threads: a method call's receiver +1/-1 pair on one cell
      from two threads is a lost-update class, and the wasm
      contention twin's pass is schedule luck, not law — the
      contended twins (two workers racing one Mutex, the MPMC
      ring with both sides live) ride the SHARED native seat,
      the rc-atomicity row cut 3 registered. What IS exercised
      cross-thread: the ATOMIC lane whole (no call convention,
      no rc touch) — native126's child PARKS on the §27-2 futex
      through the trampoline's reloaded window (the parent's
      bounded busy stretch holds the store back, so the park is
      the overwhelmingly likely path and the end state
      deterministic either way — the wait folds false at entry,
      the loop re-checks and exits) and the Mutex/RwLock guards
      run their machinery serially on each side of the join
      (mutex 42, rwlock 42, flag 1 — the readbacks ride Atomic
      cells, native124's own law). §27-7's profile table
      amendment landed with the cut (the mac lane names its
      futex + pthread seats); §27-8 names the native lanes'
      marker law. THE CHANNEL TWIN RODE THE CUT OUT — and found
      E2's OWN ALLOCATOR DEFECT, REGISTERED (session 166's
      forensic trail, the whole of it reproducible): under the
      allocation sequence a real spawn creates (the closure-env
      mint + k.alloc(32) for the pair box after the channel's
      grow_to frees), the small-block class ladder hands the
      pair box a block OVERLAPPING a live Vec spine — the
      trampoline's second k.release then decrements [pair+0] =
      the spine's first ELEMENT (the v-1 corruption law: sent 5
      read 4, sent 0 read -1; the ring's atomic words and the
      child's own stores verified byte-correct by lldb
      watchpoints armed with the child parked mid-tail at
      k.futex_wake — the stray release's x0 IS the elements
      address, its lr the trampoline's release site). The
      single-thread twins all pass (the plain ring, the
      Pad-mint shapes, the closure-mint-without-spawn, the
      do-nothing spawn — the overlap needs the real pair-box
      allocation's class-ladder state), so the heal is an
      allocator row, not a std.sync row: the class-walk/seat
      audit owns it, and the channel's native E2E (native127,
      drafted and green on wasm) lands with that heal. THE
      ROOT-CAUSE CHAIN (the register's own working theory,
      every link observed): the slice borrow's
      sretain/srelease pair runs on the slice's PTR LANE — the
      PAYLOAD address, 16 past the block base — so the count
      it tracks at [p+4] is the spine's SECOND ELEMENT; the
      pair nets zero but its ZERO-CROSSING fires k.free ON THE
      PAYLOAD POINTER, whose span-guard size read [p+12] lands
      PAST the block — a foreign word that, when it equals a
      class size, PASSES the guard and pushes the payload
      pointer into the class list; the next k.alloc of that
      class POPS it (the pair box), and the trampoline's
      second release then decrements the box's rc seat — the
      first element. THE OPEN QUESTION the audit owns: the
      buf2 ptr-lane law — strings and slices must agree on ONE
      address form (base or payload) with the sretain/srelease
      protocol, or the borrow must retain the block, not the
      payload word. The
      wasm-side wrap law healed the same session (its own
      commit, 9812b3b).]
      [THE ALLOCATOR ROW HEALED (2026-11-16, session 167) — and
      the forensic trail above RESOLVED: the "overlapping pair
      box" was never an allocator product. The engineered
      repro (the ring holding [1,·,·,48,·] when the spawn runs)
      replays the v-1 law deterministically (sent 1 read 0), and
      the watchpoint trail runs it to ground: at the spawn the
      pair box is a LEGAL bump (the class walk's own logs show
      heads[48] empty, the top monotone, every push a legal
      death's base form) — the corruption lands INSIDE the
      trampoline, at its tail's second k.release, whose x19 (the
      box seat) was CLOBBERED BY THE CLOSURE ITSELF: the
      generated code uses x19 as its own scratch WITHOUT saving
      the caller's word (the channel fixture's closure alone
      carries 46 x19 references; the recv/send path parks the
      ring's SPINE DATA there), so the tail released whatever
      the closure left — the spine's data pointer — decrementing
      cell 0. THE PAIR-PARK LAW (the heal): the trampoline
      parks the box at its frame's FREE SLOT [sp,#0x18] across
      the closure call (the consumer's x19 keeps its own [sp,
      #0x10] park); x19 is never a preservation seat on this
      road. LANDED WITH IT, the class-walk/seat audit's first
      cut (the hardening the stale-release family — the link
      seat law's own premise — has owed the ladder since the
      free lists landed): k.free's PHANTOM GUARD (a block
      at/above the bump top was never handed out — the bump is
      monotonic; it leaks in place, the span guard's family),
      THE TOMBSTONE LAW (the push stamps the walker word at
      [p+8] with 0x7E12D00D — past every walker id — and
      k.alloc's pop validates the seal plus the size word
      before handing memory out; a mid-block or forged entry
      dies at the validation, its range-guarded link advances
      the head, and a 35-drop cap bounds the retry — a self/
      cyclic link can never loop the walk), and k.release's
      DISPATCH BOUND (an id ≥ 4096 — the tombstone included,
      and every negative id through ldrsw's sign extension —
      reads "no walker", never an index past the table). THE
      OPEN QUESTION above RESOLVES BENIGN: the sretain/srelease
      protocol agrees on the payload form on every road and no
      emitter defect was needed for this chain — the payload
      word in the stale release was the closure's x19 value,
      not a borrow's lane. WITNESSES: native127 (the channel
      E2E whole, join-fenced, green on wasm32-wasi-threads) and
      native128 (the engineered v-1 shape — the pair-park law's
      own pin: it reads BAD cell 0 want 1 got 0 on any road
      that parks the box in a register the closure owns); the
      smoke's E2 file carries the legs with the decode pins
      (the frame-slot park's str/ldr pair, the #0xd00d seal in
      both k.free and k.alloc). The wasm kernel's ladder keeps
      its own audit row open (the tombstone/phantom laws are
      the mac lane's port; kernel.c's push reads the link at
      [p+0], a different seat — its port is its own cut).]
      [THE WASM TOMBSTONE PORT LANDED (2026-11-16, session
      167) — the seal rides BOTH wasm kernels whole —
      the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md)
      at the 2026-11-19 soft-cap cut.]
      [THE FUTEX SEAT LANDED (session 158, same day): §27-2's
      method list grew wait/notify_all on the lock-word class
      (u32/i32 alone — a wait compares the whole 4-byte cell;
      the wider lanes refuse by name), BOTH roads whole — boot's
      check arm + the 0xFE misc emission (wait32 subop 0x01,
      notify subop 0x00 — the subopcode pair PINNED against
      wat2wasm; the first flight's 0x46/0x47 were the xchg
      family, the validator's own decode caught it), and the
      self road's checker arm + lower + irgen lanes (the futex
      operand shape — wait's i64 timeout — special-cased beside
      the element-lane loads). TWO ID-SPACE COLLISIONS found and
      healed in flight (the seat's own lesson): boot's emit
      dispatch once routed op ≥ 7 to Shared (wait landed in
      emit_shared and silently degraded to a plain load — the
      wasm-validate catch), and the self checker's ids 56/57
      collided with intrinsics.native's isa/os (the native-gate
      now reads exactly 56-58; the futex pair rides 59/60).
      WITNESSES: futex_seat_test green through build + validate
      + wasmtime — BOTH halves live: the mismatch path (wait on
      a differing cell returns false at entry; notify with no
      waiters a unit no-op) AND the CROSS-THREAD WAKE (the child
      stores, notify_all's, and prints its tail; the main parks
      in wait(0), wakes with true, the join returns); the lane
      refusal fires identically both roads
      (futex_lane_refusal_test); diag 311, lang 183, std 46;
      the wasmtime legs 45/45 + threads 3/3 + spawn 8/8.
      THE FLIGHT'S ENGINE FIND (refined by its own probes): the
      seat's wake WORKS — the first flights' "wake lost" was
      the JOIN's own race, not the futex: a main that was
      parked in wait32 when the child ran races into join's
      wait64, and in that narrow window THIS ENGINE's child
      dies after its notify and before the done-bit OR (the
      child demonstrably completes with one more instruction in
      its tail — a printf; without it the join spun forever on
      a bit that never came). TWO HARDENINGS LANDED: the join's
      wait64 carries a BOUNDED 50ms timeout now (the loop
      re-tests, so join liveness never again depends on the
      engine's wake fidelity), and the fixture's child-tail
      print is pinned with a load-bearing note. REGISTERED
      OPEN: the child-death window itself (an engine-level row —
      RETIRED by the second wind below
      — the engine probe or a wasmtime upgrade closes it; the
      std.sync wrappers can use the seat NOW, keeping the
      bounded-spin shape the join itself learned).]
      [STD.SYNC CUT 1 + THE JOIN POLARITY FIX (session 158's
      second wind, 2026-11-13): std/sync/lib.rho lands the API
      table — Mutex.new/with, RwLock.new/read/write,
      Channel.new/send/recv/close — spin-cas backed, the
      scoped-closure law whole (the guard's value flows into the
      fn; a NAMED fn's mut param mutates through the handle —
      the type erases the mut, the call applies it, the call
      site marks it; closure literals read). THE FLIGHT'S
      HEADLINE FIND — **THREAD_JOIN NEVER WAITED**: the join
      loop's branch ran i64.eqz + br_if-exit — it exited when
      the done bit was CLEAR, so join returned IMMEDIATELY for
      unfinished children (a no-op join; every earlier spawn
      fixture passed by racing — the children usually finished
      before the parent's prints; the parked-main shapes masked
      it completely). Root-caused by a slow-child timing probe
      (join returned flag=0 in 9ms); fixed by branching on the
      bit itself (wrap to i32); all three wasmtime legs green
      again with REAL joins. The "child-death window"
      registration above is RETIRED — children never died; the
      join never waited. GAP (a) HEALED THE SAME NIGHT — THE BLOCK-TAIL SCAN LAW: the
      fnref pre-scan's miss had NOTHING to do with helpers or
      spawns — a no-return fn body's block TAIL is
      statement-shaped (the while loop as the tail expression),
      and scan_expr's silent default dropped it whole: every fn
      ref and closure under that tail was never collected. The
      default now routes the statement kinds through the
      statement walker (guarded by an explicit kind list — the
      two walkers' defaults route to each other, so the list is
      the loop breaker). GAP (b) CLOSED (2026-11-14, riding the
      spawn-state law's flight): the nested-closure mint's
      "indirect call type mismatch" — the registered shape (a
      closure passed into a call inside a spawned closure) runs
      whole now, both roads; the trap family's root was the
      per-child segment replay, not the mint (the +1 audit
      walked every lane of the chain and they balance). Pinned
      as tests/threads/nested_closure_test.rho (the capturing
      inner closure through a plain fn call in the child, the
      post-join read seeing the child's effect; r 1 / n 7 both
      roads). REGISTERED BEHIND
      THE CONTENTION ROW — THE UNALIGNED-ATOMIC TRAP: any atomic
      op through the spawn capture chain (worker closure ->
      helper -> m.with -> the guarded value's atomic field)
      traps "unaligned atomic" on this engine — minimized to
      af3/af4 (spawn + helper + one guarded atomic fetch_add;
      the non-spawned twin is green; pre-existing — verified by
      stash A/B against the fnref scan fix). THE WAT EVIDENCE
      names the family: in the two-closure module the SPAWNED
      worker's fn (f105) carries ANOTHER closure's body — a fmt
      builder prologue where `body(m)` should be — and its
      `local.get 1` then reads an unsupplied param, retains
      garbage, and traps the atomic at an unaligned address.
      REFINED ONE PROBE FURTHER: the spawn's
      [fnidx, box] is CORRECT (18 = the worker; the child runs
      the right body; the worker's chain compiles whole) — the
      trap is the MAIN'S POST-JOIN guarded read tripping over a
      DEAD cell: without the post-join read the same program
      prints "joined" clean, so the worker's run over-releases
      the guarded object. The over-release rides the
      CAPTURE-READ-TO-ARG lane itself (the af4 probe takes a
      NON-mut param + an inner rebind and still traps — the
      mut-marker is not required): the capture read's +1, the
      arg lane's own +1, and the frame/statement tails' releases
      do not balance somewhere in the chain capture-read ->
      plain arg -> rebind -> the guard's field read. One
      emit-lane cycle: a +1 audit of that chain, lane by lane. (The earlier "identities
      cross" reading is corrected by this probe — the fmt
      builder body WAS the printf-c, correctly indexed; the
      garbage was the dead value, not the wrong fn.)
      [STD.SYNC'S FUTEX BACKING LANDED (session 159, 2026-11-14):
      the design's own follow-on ("cas spin, futex wait on
      contention") — every blocking method rides a bounded 64-cas
      spin that parks on the futex seat once contention holds, the
      holder's store + notify_all waking the parked; the Channel's
      ring is the PER-SLOT-SEQUENCE shape (the count-only ring's
      claim/publish race caught by its own timing probe — a value
      dropped through both — and closed). The park lanes witnessed
      on all three types (tests/threads/sync_park_test.rho: the
      mutex's two concurrent 50000-fetch_add guards with the exact
      100000, the rwlock's certain writer hold, the channel's
      cap-1 handoffs). REPAID NOTE (2026-11-14, the docs tail):
      "a missed notify costs one timeout cycle, never a hang" was
      OVERCLAIM — the user-facing wait parks forever; only the
      join's internal wait64 carries the 50ms bound (the honest
      wording landed in lib.rho's header, the park fixture's
      header, and the archived session-159 record — superseded
      by the bound record directly below).]
      [THE USER WAIT'S OWN BOUND LANDED (2026-11-14, session
      161's tail) — the 50ms law generalized to the user
      seat, the ne-1 fold corrected — the full record moved
      verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md)
      at the 2026-11-19 soft-cap cut.]
      [THE TRAP ROOT-CAUSED AND HEALED (2026-11-14) — THE
      SPAWN-STATE LAW, and BOTH earlier readings DISSOLVED: the
      +1 audit walked every lane of the af4 chain (the worker's
      capture read, with's arg lane, the helper's rebind, the
      field borrows) and EVERY LANE BALANCES — there is no
      over-release, no crossed identity. The bisect probes
      killed the hypotheses in order: an EMPTY spawned worker
      traps (the child never touches the object); a spawn+join
      with NO mutex runs clean; a plain-field visibility probe
      shows the guarded value's CONTENT morphing into the
      POST-JOIN PRINTF'S OWN BUILDER HEADER (len/cap at the
      field seats — "pre 11 22 / post 5 64", the 5 tracking the
      format string's length byte for byte); an unsafe-seat
      allocator probe shows a POST-JOIN alloc returning the
      FIRST heap block's address again. THE ROOT: a wasi-threads
      host (wasmtime -S threads) RE-INSTANTIATES the module for
      every child over the SHARED imported memory, and the
      module's ACTIVE data segments RE-APPLY at each
      instantiation — resetting the allocator state words
      (bump/end/classes/heads, the whole segment-0 span) under
      the parent's live heap. The post-spawn allocations then
      hand out addresses INSIDE live blocks: the post-join
      printf's builder lands ON the guarded value, the atomic
      lane reads the builder's bytes as a pointer, "unaligned
      atomic". (A bare wat experiment with a DEFINED memory
      shows no replay — the child gets its own private memory,
      which is why the import seat is the wasi-threads
      convention — and why the rho module, which imports, pays
      the replay.) THE HEAL: the threads profile serializes
      every data segment PASSIVE + a DataCount section, and
      _start carries a memory.init/data.drop prologue that
      applies them ONCE (the child's instance never runs
      _start) — the emit-side marker OP_DATA_INIT_ALL expands
      at serialization against the FINAL segment table (the
      literal pool grows in a late pass; a count snapshotted at
      emit time would miss segments). BOTH roads whole: boot's
      writer/loader/interpreter (the folding runner executes the
      prologue) and the self road's std.wasm twin; the loader
      parse covers the FC 0x08/0x09 pair (memory.init's LEB
      order — segment index, then the reserved memidx 0 —
      PINNED against wat2wasm), passive entries, and the
      DataCount section. THE CONTENTION ROW LANDED WITH IT:
      tests/threads/sync_spawn_test.rho — two REAL threads x 150
      guarded fetch_adds through the helper's mut convention,
      n=300 stable over repeats, BOTH roads. WITNESSES: the
      af3/af4 repros print clean both roads (child done / n=1);
      selftest 2342/0; boot suites 650/650; the wasmtime legs
      45/45 + threads 5/5 + spawn 10/10; battery_wasm_v2's
      post-pass row re-seated on the real threads build (the
      hand-flipped shared module without the prologue is the
      OLD shape — its segments would strand unapplied);
      battery_wasm 16/16; fmt fixpoint held.]
      [E2's LINUX WINDOW, CUT 6A LANDED (2026-11-19, session
      173) — THE LINUX FUTEX TAIL: the §27-2 wait/notify pair
      seats on the linux roads through the real futex(2)
      (k.futex_wait/k.futex_wake — the raw leaves in both rt
      bands; the drivers' push widened past the mac gate, the
      mac road's sync dispatcher still claiming the names
      first so the ulock bytes stand). THE TIMESPEC LAW: the
      syscall's timeout seat is a POINTER to {s64 secs, s64
      nsecs} — the leaves build the pair on their own frames
      (arm64: sub/madd/str with the ADD-immediate SP form; amd64:
      the imm32 imul — 1000 does not fit the 6B imm8 — then the
      two-push pair, [rsp]=secs) and hand the frame pointer
      (arm64 x3 / amd64 r10, the syscall convention's own 4th
      seat). THE OPS: FUTEX_WAIT_PRIVATE (128) / FUTEX_WAKE_
      PRIVATE (129) with val=-1 (wake every waiter — the
      ULF_WAKE_ALL law's twin). THE FOLD LAW (the lower's != 0,
      the wrapper's contract): the raw rc maps — woken 0 → 1,
      -EAGAIN (-11, the entry mismatch) → 0, -ETIMEDOUT/
      -EINTR → 1 — arm64 pins it with a movn'd -11 + SUBS +
      b.eq, amd64 with cmp eax,-11; setne; movzx. THE 32-BIT
      WORD LAW (registered edge): futex compares the LOW 32
      BITS of the cell against the expect's low 32 — the
      darwin ulock compared the full word; the seats agree on
      every value the fixtures pin, the wide-divergence row is
      the registered edge. THE SPLIT: the arm64 ELF road
      answers WHOLE (the LSE atomic lane seats both arm64
      roads since cut 1 — no road gate rode it); the AMD64
      road keeps its ATOMIC-family refusal at the isel door
      (the message trued: the lock forms are CUT 6B's row —
      the futex leaves themselves seat now, but no amd64
      program reaches them until the atomic lane lands); the
      pthread trio's refusal narrowed to its own names (the
      clone cut owns their linux tails). E2E: native137 — the
      mismatch half (false AT ENTRY, -EAGAIN folding 0 — the
      row doubles as the EINVAL discriminator: a malformed
      timespec folds true and fails it), the bound half (true
      within the 50ms law), the noop notify, the post-store
      re-wait pair — the arm64 ELF road green under docker,
      the mac road green on the host (same fixture, the ulock
      seats). Witnesses: the battery's cut-6a row (arm64 build
      green, amd64 refusal named, mac + wasm green), the
      smoke's e2f legs (the docker exec + the amd64 refusal
      row), the canary byte-identical.]
      WITNESSES: sync_mutex_test green through build + validate
      + wasmtime BOTH roads at the sequential-double-helper
      shape (300 guarded atomic increments, the named-fn mut
      convention, the read-back); the threads leg 4/4 (the row
      joined the concurrent corpus); README's package list
      carries sync.]
- [x] **E3 (0.4.0) — THE native91 PIN RECAST**: the pin's own
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
## Wave F — the user surface (std + toolchain; most rows zero boot C)

- [x] **F1 (0.4.0) — `std.text`**: split/split_once/rsplit/lines/
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **F2 (0.4.0) — `std.io` BUFFERED**: read_line rides a 4K
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **F3 (0.4.0) — COLLECTIONS COMPLETION**: Vec.new/
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **F3a (0.4.0) — THE CLOSURE-REBIND SEAT** (registered
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **F4 (0.4.0) — FOR OVER CONTAINERS + THE ARRAY'S DYNAMIC
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **F4a (0.4.0) — FOR OVER CONTAINERS**: LANDED WHOLE
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **F4b (0.4.0) — THE ARRAY'S DYNAMIC INDEX**: LANDED
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **F5 (0.4.0) — THE CLI CONTRACT**: LANDED WHOLE
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
## Wave G — the evidence line (the four standing promises become shippable assets; docs-first, no compiler change)

- [x] **G1 (0.4.0) — THE BENCH LINE, WITH ITS BARS**: LANDED
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **G2 (0.4.0) — THE DETERMINISM CLAIM, PUBLISHED**: the
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **G3 (0.4.0) — THE PANIC CATALOG + CONFORMANCE MAP,
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **G4 (0.4.0) — THE TWO-COMPILER METHOD NOTE**: the
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [x] **G5 (0.4.0) — THE ONBOARDING FACE**: LANDED WHOLE
      LANDED — the full record moved verbatim to
      [the landed-records archive](../status-log/2026-11-15-w040-register-landed-records.md) at the
      2026-11-15 soft-cap cut.
- [ ] **G6 (0.4.0) — THE RELEASE CUT**: RELEASE.md 0.4.0, dist
      regenerated on all three platforms, the plugins' embedded
      rho.wasm re-minted, and the final gate + ring + superdiff
      whole. The release commit checks the tail-zero list below,
      every cell.

## The no-partial-landing law (this register's own close)

A row lands whole. A DEFERRABLE row may move whole to the 0.5 file
only after its owner proves that every workload advertised by 0.4.0
still has a complete path. A RELEASE-BLOCKING row — W.0.4.0h's
compatibility decisions and D2's native C lane included — cannot move
while the mission stays unchanged: the release waits or the public
claim narrows in the same commit. A half-landed row remains the
dangling thread this register exists to cut. The classification and
integration law lives in [`docs/evolution.md`](../evolution.md).

The release gate's tail-zero checklist: the conformance map holds no
empty row; typarity and the port map are green or every skip
carries its reason; fmt and dump answer for EVERY new construct
(both printers byte-identical); every prelude edit rode
`tools/embed_prelude.py`; each canary re-pin rode its landing
commit; the tree greps to ONE Map shape and ONE Iterator shape;
native91 is the recast green pin; the main protocol's three
shapes are pinned with the u8 hole's diag row; the CLI goldens
hold; README, RELEASE, and development.md agree with the tag;
W.0.4.0h has an explicit decision for every compatibility-sensitive
row and every accepted change's implementation/migration rows are whole;
D2a–D2f are whole; and §9's `registered` rows are all `owned`
or re-pointed at 0.5 under the deferrability rule above.

## The wasm-line acceptance table

| dimension | holds when |
| --- | --- |
| runtimes | wasmtime and node run the WASI face out of the box; one browser demo rides the vite plugin (a WASI shim or the `--export` pure-function face) |
| host interop | the two-segment extern and `--export` keep their official JS-host examples; any later WIT/component lane follows `docs/design/interoperability.md` additively, with generated bindings and no redefinition of the existing faces |
| capability | the threads profile, v128, host FFI, buffered io, and the std.text/json/collections surface are complete for application work |
| size and time | the hello-wasm size is pinned, G1's bars hold, and the bench table is published (G1) |
| toolchain | one `rho` entry: build/run/check/fmt/test/pkg/lsp green; LSP references/rename; `fmt -w` |

## The native-line acceptance table

| dimension | holds when |
| --- | --- |
| platforms | mac-arm64 Mach-O and linux arm64/amd64 static ELF from the release cut, codesign and `nm` clean |
| capability | args/environ, fs (read/write/readdir/metadata/rename/remove/seek/tell), time.now, rand-os, the wasi stat seats, threads, Mutex/RwLock/Channel |
| C interoperability | D2a–D2f hold: import AND export, callbacks, linking, ownership, generated bindings, and real C/Rust-or-Go consumers; no panic crosses the ABI |
| evidence | native91 GREEN whole (E3); the differential native leg byte-compares stdout + exit on all four roads |
| proof of life | one real CLI tool in `examples/` built and shipped (G5) |

The 0.5 reservations (first-class ranges, generic aliases, `@`
bindings, `repr(packed)`, the §30 seats, ulc's profile, windows)
live in their owning files; §9.2 indexes them. Nothing in this
file re-opens a frozen form — spec §10's compatibility promises
own those, and the breaking window spends itself exactly once,
here.
