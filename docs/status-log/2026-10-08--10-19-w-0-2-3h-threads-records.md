# Status-log archive — 2026-10-08 … 10-19: the W.0.2.3h threads wave's landed records

Moved VERBATIM from
[phase-w-production.md](../roadmap/phase-w-production.md) at the
1,400-line soft cut (session 115): ids, wording and pins untouched, so
every commit message or code comment that names one still resolves.
The row keeps its one-line pointer per slice; the plan and the open
tail (the native threads lane rides 0.3.0's N1.x) stay in the row.

      [docs-first settled 2026-10-08 session 21: type-system §27
      (eight laws — Shared[T] the atomic-counting wrapper over
      struct refs with Shared.from/get, Atomic[T] the scalar slot
      with new/load/store/fetch_add/fetch_sub/cas, weak's
      thread affinity as a COMPILE error at spawn boundaries,
      the never-list seat + zero-safety split, the have_threads
      capability const with dead-branch pruning + the
      'thread: spawn refused by host' named panic, the
      thread_spawn PRELUDE ANCHOR (inert on wasm32-wasi where
      atomics fail validation — the surface desugars per
      target), the D19 profile table, and the
      outside-the-deterministic-floor law); spec.md amended in
      FIVE places (§1.4 the shared amendment — atomic RMW at
      shared points, counts stay exact; §3 the panic row; §6
      the capability const; §8 the concurrent exclusion; §12 the
      // concurrent: true + // final: repeat-run protocol);
      §1.6/syntax §4.3 whitelist gains Shared/Atomic refusals.
      SLICES: h1 = docs-first (this); h2 = the checker surface
      (Shared/Atomic type formers + their never-list seats +
      the spawn-boundary weak refusal + capability const) with
      NO emission (the types refuse to emit on wasm32-wasi by
      the profile law — a clean named diagnostic, not a
      validation failure); h3 = the concurrent test-protocol
      runner leg (// concurrent: true + // final: repeats);
      h4 = the wasi-threads profile (shared memory + the atomic
      lanes) — may ride native 0.3.0's timeline.
      [h2 LANDED 2026-10-08 session 21 on both compilers (95f174a):
      the contextual type formers parse on both; the ELEMENT LAWS
      (Atomic one integer/bool; Shared a struct reference); the
      §27 never-list seats with their own messages; zero-safety
      (Atomic iff its scalar, Shared never); the FFI whitelist
      refusals; the EMISSION GUARD in payload_lanes (unreachable
      today — no constructor expression — the h4 backstop); the
      fmt printers render both. THE SELF SIDE GAINED A
      DECL-ANNOTATION WALK (struct fields, enum payloads, fn
      sigs under the decl's OWN gparams + the owner-generics
      graft) — closing a PRE-EXISTING gap: self silently
      accepted unknown field types where boot refuses. Pins:
      shared_atomic_decl_test + 4 diag rows. Verification:
      selftest 2099/0; suites 278/278; battery 220/220 (after
      the owner-generics graft fix); superdiff 273/0/5; typarity
      125/125; astparity 168/168; BOTH canaries unmoved; fmt
      fixpoint both printers. h3 LANDED 2026-10-18 session 65 on
      both compilers: the runner leg of the protocol — `//
      concurrent: true` (value exactly `true`, anything else a
      VISIBLE refusal, the B2 law's shape) exempts the file from
      out/err byte pins (§8: output comparison cannot apply) and
      switches the case to repeat-run invariants: 3 fresh
      instances (wasm_run instantiates per call), every run
      reaching the defined exit, every run's stdout TAIL agreeing
      with the `// final:` pins (whole lines at a line boundary
      that end the stream — state, not schedule; no pins vacuously
      agree). The combination law: `// concurrent: true` + `//
      expect:` refuses visibly (a must-fail fixture never runs).
      Header refusals are byte-identical roads (the pin-law
      class); run-failure reasons carry the run index (`run 1/3:
      ...`) with newlines flattened one-line (boot's verdict_write
      law, the self runner's flat_excerpt twin). The recorded
      no-honest-user rationale is RETIRED by the no-skip
      directive: the mechanics are covered by degenerate users
      (the marker protocol has real semantics for thread-free
      programs too — the repeat-exit + tail-agreement invariants),
      while the full interleaving exercise honestly rides h4.
      Pins: boot testruntest 7 rows (the repeat count OBSERVED via
      a per-run appended byte — exactly 3 after `rho test`; the
      out-exemption positive; final-mismatch, per-run exit,
      malformed marker, expect-conflict, and line-alignment
      negatives), tests/lang/concurrent_marker_test.rho (the
      suite-visible fixture, both roads), the self battery row
      "the concurrent protocol" (collect_headers parses + the
      inert out pin + both refusals + the run law through
      run_paths; battery_selfrun_tail 24/24), and the four
      selfcli-channel probes (wording parity verified live). NOTE:
      the self executor's io is the in-memory virtual fs (fd >= 4
      parks in Exe.files — the sandbox's own law), so the
      append-byte observation is boot-side only; the self side's
      3-run count rides its code shape + the battery's pass/fail
      matrix. Verification: selftest 2192/0; rho test tests
      347/347 (out.txt regenerated); battery_selfrun_tail 24/24;
      fmt fixpoint clean (runner + battery + fixture, tier B);
      conformance map green. h4 (the wasi-threads profile)
      LANDED IN SLICES 2026-10-18 session 65 (the no-skip
      directive): slice 1 seats boot's wasm layer (the 0xFE
      family — 13 subopcodes pinned against wat2wasm
      --enable-threads, the single-threaded exec fold, the
      shared-memory flags law 0x00/0x01/0x03 with 0x02 refused);
      slice 2 mirrors every self layer (ops/code/run/wat/model +
      std.wasm, read_code -> Result for the named refusals);
      slice 3 is the TARGET PROFILE (D19 made real): boot grows
      `--target=wasm32-wasi|wasm32-wasi-threads` (build-only,
      unknown targets refuse by name — never probed), the
      threads post-pass marks the module's memory SHARED with
      max = the wasm32 ceiling 65536 (the same law the
      interpreters' MEM_PAGES_MAX already enforces; a shared
      memory cannot grow past its max, and the kernel's heap
      grows under it — the first cut pinned min==max and the
      kernel's first grow hit the defined out-of-memory panic,
      the fold the E2E caught); the selfcli TARGET: surface grows
      the same two wasm names with the same post-pass over
      BuildOut. THE EXTERNAL CONSUMER LEG: a real program built
      with the threads target refuses PLAIN wasm-validate
      ("memory may not be shared: threads not allowed" — D19 from
      the consumer's own wording), validates + RUNS under
      wasmtime -W threads -W shared-memory ("shared hello",
      rc 0) on BOTH roads (boot's flag and the selfcli channel).
      Slices 1-3 pins: selftest 2262/0 (the wasmtest trio + the
      threads e2e + the clitest target law), battery_wasm 26/26
      (the byte pins + the fold + the refusals + the flags law +
      the shared post-pass row), rho test tests 347/347, the
      seed canary byte-identical (the default target's bytes are
      unchanged — the pair-gate law), tier-B fmt byte-clean.
      SLICE 4 (Atomic[T]'s scalar emission, boot, 2026-10-18
      session 65): the §27-2 surface lands — Atomic.new(v) (both
      parse shapes) + the five intrinsic methods (fixed
      signatures, named arity/type refusals) seat in the checker
      (Sem.atomic_op rides to the emitter, the intrinsic-call
      law's own shape); the cell is a one-field rc block (16-byte
      fixed-ABI header, walker 0 — a raw scalar releases nothing),
      new() plain-stores the initial value at +16 (fresh block,
      pre-publication), the methods emit the 0xFE family at the
      payload offset, cas folds old==expect at the ELEMENT'S OWN
      WIDTH (the first cut's i32.eq failed wide-lane validation).
      THE PROFILE LAWS: g_emit_threads gates every atomic emission
      (a named build-time refusal — D19); h2's payload_lanes guard
      now admits Atomic under the threads profile (Shared still
      refuses — its emission is a later slice); a `// concurrent:
      true` file compiles under the threads profile (§12 marks
      thread-USING programs — h3 and h4 meet: the corpus row's
      every output line rides a final pin, full value coverage
      under the repeat protocol). E2E: the corpus program
      validates (--enable-threads) and runs under wasmtime -W
      threads -W shared-memory with byte-identical stdout on both
      lane widths. Pins: tests/lang/atomic_slot_test.rho (351/351,
      out.txt regenerated) + three diag rows (the profile refusal
      unmarked, the fixed arity, the closed method set); the self
      road rides a RECORDED superdiff skip (io_test's own class —
      the self twin is the next slice); selftest 2262/0; the seed
      canary HOLDS. SLICE 5 (the self twin, 2026-10-18 session
      65): every layer mirrors — the checker's two intercepts
      (Atomic.new + the five methods, e.intr ids 32-37, boot's
      wording), IrOp.Atomic (sub/width/operands — the Simd
      family's own shape), the lowering (the cell rides the self's
      header-ref law: k.alloc(16+w) + plain Store at +16 +
      Retain; the D19 guard on Lower.threads — the native flag's
      own carrier, threaded build_wasm_g -> lower_into ->
      lower_fn_all_t2), irgen's arm (t1=16 memarg), and THE PASS
      PIPELINE'S THREE ARMS — the find of the slice: the passes'
      per-op matches treated the unknown Atomic as opaquely
      useless — DCE ate the cell's def, the escape analysis
      frame-slotted the object, and the module read garbage
      (wasmtime agreed with the interpreter: the module itself
      was wrong). subst_op substitutes the operands, the use-walk
      counts them, esc_op_mentions marks the cell escaping (W.R3's
      own law: an object flowing into an unknown op never
      frame-sits). THE E2E: the corpus row rides the SELF road
      (`rho-self test` 1/1 — the runner's concurrent->threads
      seat) AND the self-built module runs under wasmtime -W
      threads -W shared-memory with BYTE-IDENTICAL stdout to
      boot's, rc 0. The superdiff skip's reason moved: not the
      missing twin (it landed) but superdiff's build lane
      carrying no --target (io_test's own harness-artifact
      class). Proofs: battery_wasm 26/26; battery_selfrun_tail
      24/24; battery_front 46/46; selftest 2262/0; rho test
      tests 351/351; the seed canary HOLDS; tier-B fmt clean
      (three drifted sources healed same-slice). SLICE 6 (the
      Shared wrapper's emission, boot, 2026-10-18 session 66):
      §27-1 lands on the boot road. THE KERNEL TWINS k.atain/
      k.atrelease — the Shared cell's counting rides ATOMIC RMW
      (rmw32.add/sub on the rc at +0; the release's OLD value
      drives the once-only death check, then the FACTORED death
      tail build_release_death_tail — the walker dispatch, the
      wrc linger and the free-list push shared with the plain
      release, no copy), installed under the threads profile
      ONLY (an uncalled atomic fn would still fail -W no-threads
      validation — D19; their ids stay 0 on plain). THE SURFACE:
      Shared.from(v) (both parse shapes, the Atomic.new twin;
      the operand's +1 MOVES into the cell — the wrap retains
      nothing) and s.get() (one PLAIN retain on the wrapped
      ordinary object — "borrows under the shared count" — the
      caller's hold on the cell is the safety). THE COUNTING
      SITES: ty_is_rc admits TY_SHARED and two pickers
      k_keep_of/k_drop_of route every managed counting site
      (binding reads, field reads/overwrites, struct-lit/walker/
      closure/slice-element paths, enum/tuple row reads) to the
      twins for Shared; when the twins are absent (plain) the
      pickers answer the PLAIN pair — a Shared VALUE cannot flow
      there (every constructor refuses) but a DECLARED field's
      walker must still validate (the h2 decl-only rows: a call
      to index 0 is an invalid module however dead). THE CELL:
      one-field rc block, the payload at +16 stamped with THE
      one shared_walker (T-independent: a plain release of the
      wrapped ref — the wrapped object stays ordinary, §1.4's
      amendment touches only the cell's own lane), reserved in
      the prescan on ck.saw_shared (the whole-program bool —
      set by the annotation law AND Shared.from, the inferred
      let has no annotation), seated after the slice-elem family
      and before the closure walkers. THREE LATENT DEFECTS THE
      EXACT-COUNT ORACLE FOUND: (1) the intrinsic methods never
      consumed the receiver read's +1 — the Atomic corpus had
      LEAKED silently since slice 4 (walker 0 makes its counts
      unobservable); every method now drops the receiver at its
      tail (the Shared cell could never die); (2) elem_width
      sized the W.0.2.3h cells 8 (the i64 fallthrough) — the
      slice stride read garbage ("slice 71"); they are one i32
      reference lane, 4; (3) ck_record_slice_elem and
      slice_walker_of gated TY_APP — a []Shared registered no
      family walker and its elements leaked at the block's
      death; both now admit the cells. AND ONE PRE-EXISTING
      KERNEL DEFECT, fixed in the seat: k.weak_get's Some
      retained a peek NO consumer ever released — every tag-only
      `w.get() != Option.None` leaked the object's +1 forever
      (found because the Shared corpus pins death through Drop
      hooks and weak observation; the plain-program twin b9
      proves it predates h4). The peek now rides the wrc pin
      (§9's "the consumer's keep owns it" — the consumer that
      binds is MATCH: emit_match retains the scrutinee's payload
      lane when the scrutinee IS a weak.get (Sem.weak_peek,
      None's 0 rides the pool guard) and releases it at the
      match's end; tag-only and let consumers take no keep).
      THE KERNEL BYTES MOVED: the seed canary regenerated
      (seed.wasm + seed.sha256, the gate's own same-commit law).
      PINS: tests/lang/shared_cell_test.rho (358/358 — every
      carrier: copies, arguments, fields literal/read/overwrite,
      slice elements, closure captures; every output line a
      final pin; drop 3/drop 7/drop 9 pin the exact-count death
      order) + five diag rows (profile/from-arity/from-nonstruct/
      get-arity/closed method set) + five kernel selftest rows
      (the twins' presence law) + THE WASMTIME THREADS LEG:
      tools/wasmtime_leg.py grows threads_leg() — every
      // concurrent: true file under tests/lang builds with
      --target=wasm32-wasi-threads and runs under wasmtime -W
      threads -W shared-memory against its final pins (3/3;
      the external oracle now guards the atomic AND shared
      emission in the gate). superdiff: the five shared diag
      rows + the corpus row ride a RECORDED skip (slice 7's
      twin flips them; atomic_slot's own class); the remaining
      2 fails (as_nonnum, v128) are PRE-EXISTING (proved against
      the pre-slice tree; the sweep ledger owns them).
      Verification: selftest 2267/0; rho test tests 358/358;
      battery_wasm 26/26; wasmtime leg 44/44 + threads 3/3; fmt
      fixpoint clean. SLICE 7 (the Shared twin, self, 2026-10-18
      session 66): every layer mirrors. THE LANE: IrTy.Shared —
      one i32 lane like Weak, and the counting routes BY LANE in
      irgen's Retain/Release arms (k.atain/k.atrelease with the
      plain-pair fallback when the twins are absent — the ids
      default -1, and the first cut's `!= 0` guard PASSED -1
      through to the LEB writer: "integer representation too
      long" from wasmtime on the h2 decl row; the guards are
      `> 0`). ir_ty maps Ty.Shared to the lane, is_rc admits it
      — every generic counting site picks the twin with NO
      per-site audit (the lane IS the picker; boot's per-site
      audit was the price of its typeless emitter). THE WALKER:
      ONE T-independent cell walker seated through the SLICE-ELEM
      REGISTRY — from() registers the SENTINEL kind Shared[bool]
      (an impossible element: the §27-1 element law refuses
      non-struct wraps), stamps via the NEW IrOp.WalkStampReg
      (cell-base geometry, registry-region id — no lower/gen id
      drift by construction; subst/use/escape arms mirrored), and
      gen_slice_walker_fn emits the single-release body for the
      sentinel EXACTLY (Shared[bool] — the first cut matched any
      Shared element and a []Shared[Cell] slice got the cell
      walker instead of the per-element loop: "slice 14" then no
      deaths; a real Shared element's loop releases through the
      atomic twin). THE STRUCT WALKER: WalkAct.WArel (lay's
      classification + irgen's arm + the native driver's release
      table) — a Shared-typed FIELD dies through the twin; the
      cells also force the walker bit (a first draft missed it:
      the holder never walked, drop 3 never fired). THE ESCAPE
      GATE: a Shared-typed Retain never aliases (the counting is
      a real call on the pointer — the candidate escapes; slice
      5's Atomic lesson, the counting twin's shape). THE DEFECT
      MIRRORS: the Atomic methods' receiver +1s now die with the
      call (the leak boot's slice 6 found — the self had carried
      it since slice 5); elem_width_of seats the cells at 4; the
      kernel weak_get peek retain is GONE and MATCH is the
      consumer that keeps (low_match: the weak.get scrutinee's
      payload lane retained at the park, released at the join —
      None's 0 lane rides the kernel guards). PROOFS: the corpus
      rides BOTH roads — `rho-self test` 1/1 AND the selfcli
      TARGET:wasm32-wasi-threads channel builds it under wasmtime
      -W threads -W shared-memory with stdout BYTE-IDENTICAL to
      boot's pins; superdiff 349 pass (the five shared diag rows
      now agree on both roads; the two remaining fails — as_nonnum,
      v128 — are PRE-EXISTING, the sweep ledger owns them); the
      atomic corpus 1/1 on the self road; battery_front 46/46,
      battery_ir 9/9, battery_stmt 49/49, battery_selfrun 26/26,
      battery_wasm 26/26, battery_selfrun_tail 24/24; the SELF
      canary regenerated (seed.self.wasm + sha, determinism
      proven first: two rebuilds byte-identical); the fmt
      fixpoint healed irgen_base's one PRE-EXISTING drift (an
      inline if from the slice-5 era). SLICE 8a (the spawn anchor,
      boot, 2026-10-18 session 66): the surface lands with every
      deterministic law tested. HAVE_THREADS: the prelude declares
      the const; the checker applies its value per the TARGET
      PROFILE unconditionally (the prelude's literal is a
      placeholder — the fold only walks root consts, and the
      prelude's konst read needed the konst SEM SLOT the prelude
      ladder never set); --set overrides either way; the
      comptime-if prunes the dead path whole. THE ANCHORS:
      thread_spawn(f: fn()) -> i32 / thread_join(tid) — prelude
      anchors in the io family (never emitted, reserved-skipped).
      The threads tail: an ALLOCATOR-FREE handshake — 64 fixed
      [fnidx, box] slots in the state region 7168..8192 claimed
      by rmw.add, the closure pair parked with ATOMIC stores
      (release), the wasi import ("wasi" "thread-spawn",
      (i32)->i32 — pinned against wasmtime 40 live) called with
      the SLOT INDEX; the module EXPORTS wasi_thread_start (the
      (tid, slot) entry: acquire loads, the fn-value call through
      the deduped signature seat, the box's moved +1 released,
      the tid's done bit OR'd into the u64 join mask via
      i64.atomic.rmw.or 0x34 — pinned against wat2wasm); join =
      the futex wait64 loop on the mask. The plain tail: the §3
      NAMED PANIC 'thread: spawn refused by host'. The slot
      table's 65th claim is the defined panic. §27-3 SEATED: the
      spawn boundary's weak-affinity refusal (the closure body's
      outer weak mentions — a checker walk at the call). THE
      MARKER LAW: `// concurrent: wasi` — the runner builds +
      validates, the run rides the external lane (spec §12
      amended). TWO LATENT BOOT DEFECTS FIXED IN THE SEAT: (1)
      the closure pre-scan walked comptime-DEAD branches and
      emitted never-checked closures (the first call inside died
      "call without resolution"; probeable with a USER const
      since B5.1); both pre-scans (closures + the spawn walker)
      are liveness-aware now; (2) wat_atomic's table lacked
      rmw.or (the spawn module's wat dump printed "?atomic"). The
      canary regenerated (the prelude grew). HONESTLY OPEN under
      h4 (the recorded tail): (a) THE LIVE RUN — the module
      validates (--enable-threads) and every deterministic law
      passes, but under wasmtime 40 -S threads the CHILD ENTRY
      never invoked our closure (the plain-store race WAS found
      and fixed — atomic release/acquire pairs now; the remaining
      gap is the host contract's invocation timing — probes
      recorded in the session log — then TWO MORE REAL FINDS
      landed: the module must IMPORT its shared memory from the
      host ("env" "memory" — a module-DEFINED memory gives every
      child its own copy: probed live, the child's atomic store
      never became visible; the writer's import-memory path grew
      the shared+max limits, and a spawning module rides it), and
      the STATE DATA SEGMENT covered the slot table — wasmtime
      builds a FRESH instance per child and re-applies active
      segments to the shared memory, wiping the parent's parks
      (the segment now ends below K_THR_BASE; the child then
      stopped trapping); the E2E now runs CLEAN end-to-end under
      wasmtime — no trap, joins return, done-bits propagate
      child→parent — but the closure body still does not run:
      the child's PLAIN loads/stores read zero where its own
      ATOMIC RMW works (a self-test probe pinned it: store 4242,
      load back 0, same thread) — an instance-memory quirk of
      wasmtime 40's experimental -S threads (the crate is
      REMOVED upstream; the surface is dying there). The E2E row
      rides concurrent:wasi (build+validate green; the live run
      waits on a host that honors the model — or the 0.3.0
      native threads lane); (b) SLICE 8b — the SELF TWIN (the
      prelude const + anchors + the emission + the marker's
      runner seat; the prelude TEXT is already synced); (c) THE
      ALLOCATOR LOCK —
      children that allocate race the kernel's free lists until a
      profile-gated lock lands (the E2E's children are
      allocation-free by construction; §27-8's outside-the-floor
      law covers the gap). DEFECT HEALED 2026-10-19 session 67,
      pre-8b: the slices-5/7 self seats had shadowed the v128
      sub/mul ids (32-39, boot's append-only INTR_* contract) —
      the concurrent intrinsics moved to 48-55 and all eight lane
      shapes are pinned through battery_selfrun (the gate's leg
      2b owns the re-collision class). SLICE 8b (the SELF TWIN,
      2026-10-19 session 67): every layer mirrors. THE COMPTIME
      LAW FIRST: the self's lowerer walked BOTH if arms while the
      checker checks only the live one (defect 92's lower-side
      gap — a dead arm's unchecked code died 'not a local or a
      const here'; healed as 8b-0, corpus row ctprune_test +
      battery row), then have_threads rides ck.consts per the
      target profile (build_wasm_g seats it BEFORE the --set loop
      — an explicit --set wins either way). §27-3 seats the
      spawn-boundary weak walk (boot's spawn_sees_weak twin, case
      for case — the match scrutinee included on BOTH roads), and
      the ANCHOR VALUE LAW lands with it: the prelude's anchors
      are value-less (thread_spawn/thread_join/io family — boot's
      emit_fn_is_valueable twin; a user fn wearing the name
      shadows and stays valueable — fn_value_ref's candidate
      collection gained the module-local shadow law that
      missing law made 'let f = <user io_read>' die on the self
      while calls resolved), pinned by the anchor_value diag rows.
      THE EMISSION: low_call intercepts the anchor pair — the
      plain tail is Term.Trap('thread: spawn refused by host')
      (the corpus refusal row passes both roads), the threads
      tail parks the closure pair through ATOMIC stores at the
      claimed slot (rmw.add's old value; the 65th claim traps)
      and calls 'ext:wasi:thread-spawn:i>i' — the W.R10 ext-key
      pre-pass seats the import before the kernel, no new
      machinery; thread_join is the done-bit wait64 loop in the
      block IR. IrOp.Atomic GAINED its memarg offset (16 = the
      rc cell's payload; 0 = the state-region seats), the 0xFE
      family seats 0x34 (i64.atomic.rmw.or — wat name, natural
      alignment, the interpreter's fold), and std.wasm's IMPORTED
      memory gains the shared+max flags law (the reader gained it
      too — and a min/max swap in the imported-limits read healed
      with it). The state data segment ends BELOW the slots
      (7168) exactly as boot's chase found; the wasi_thread_start
      entry (acquire loads, call_indirect through the (i32)->()
      shape, k.release of the moved +1, the or64 mark) exports
      when the program spawns under the threads profile, and the
      spawning module IMPORTS env.memory. THE NOTIFY FIND (both
      roads): the entry's or64 does NOT wake a sleeping wait64 —
      the futex contract demands memory.atomic.notify — wasmtime
      -S threads proved it live (the parent slept forever while
      the bit stood set; the join only worked when the parent's
      spin lost the race); boot's entry carried the same latent
      hole and gained the notify in the same slice. THE RUNNER:
      `// concurrent: wasi` seats the marker (malformed refuses
      with 'want true or wasi'), the run builds under the threads
      profile + load-validates and rides the external engine
      (boot's run_case_child twin); the runner's out/err compare
      gained boot's ONLY-WHEN-PINNED law (the panic rows: the
      message lands on stderr unpinned — the self compared
      unconditionally and failed the refusal row the boot road
      passed). The wasmtime leg GROWS spawn_leg(): every
      concurrent:wasi row under tests/threads, BOTH roads (boot's
      --target flag and the selfcli channel), validated
      --enable-threads and run under -S threads — the pinned law
      is the clean run (rc 0, no trap, joins return; the closure
      body's partial visibility stays the recorded host quirk —
      counter 8/0, the pin 300 unassertable). superdiff: the
      spawn rows (panic/gate/diag) ride BOTH roads clean — 355
      pass, the v128 PRE-EXISTING fail HEALED by the id move (the
      sweep ledger row retires), spawn_join joins atomic_slot's
      recorded skip (the plain build lane carries no --target;
      D19 refuses the atomics on both roads — its channel is the
      spawn leg). RECONSIDERATION ITEM (recorded 2026-10-19, session
          67): the spawn slot table's claim counter is MONOTONIC —
          64 spawns per program, the 65th claim the defined panic
          (the settled §27-6 law; spawn_slots_test pins the
          within-limit 60-pair law clean on both roads). A
          RECYCLING redesign (the join freeing the slot) is a
          docs-first reconsideration, not a defect. The E2E now
          runs LIVE on both roads: children
      run their closure bodies (their prints surface), the done
      bits propagate, joins return through the notify. THE
      WEAK-PEEK RESURRECTION (session 67's floor find, healed in
      the h4 close): slice 6's peek law moved the keep from the
      kernel's Some arm to the match's park — but weak_get's None
      row carried the VIEW POINTER on its ref lane, so the park's
      retain wrote rc 0 -> 1 on a dead object and the NEXT probe
      read Some off the stale payload (both roads, latent since
      slice 6; the floor battery's weak row caught it at the
      first full gate since). The None row's ref lane is 0 now
      (select-shaped — the tag's if keeps its single-result
      blocktype); corpus row weak_linger_test pins the class. PROOFS:
      rho test tests 365/365; rho-self test 1/1 on every spawn
      row; selftest 2267/0; battery_wasm 27/27 (the 0x34 seat +
      fold + the shared-import row); battery_selfrun 28/28; the
      seed canaries HOLD (boot's emission moved only under
      threads+spawn); wasmtime leg 44/44 + threads 3/3 + spawn
      2/2; tier-B fmt byte-clean. THE ALLOCATOR LOCK
      (§27-8, 2026-10-19 session 67, h4's closing slice): the
      kernel allocator rides a cas spin lock at K_THR_LOCK 7692
      — k.alloc's WHOLE body (the class heads, the bump, the end
      word) and the death tails' free-list PUSH hold it; the
      walker runs OUTSIDE (a nested release would self-deadlock
      inside); the OOM panics never return (no unlock rides
      them); atain/atrelease share the release tail so the push
      law covers them. Threads profile ONLY — the plain profile
      emits not a byte of it (both canaries prove it: boot's
      held, the SELF canary was REGENERATED for the state
      segment's 7168 end — the slice-8b commit had missed it,
      the gate's leg 2f law caught the miss here). The corpus
      row tests/threads/spawn_alloc_test.rho (conc:wasi) seats
      allocating children; the live race proof rides a conforming
      host (wasmtime 40's plain-read quirk), the row pins the
      build + validation and the wasmtime spawn leg runs it
      CLEAN on both roads (4/4 with spawn_join). h4 CLOSES HERE:
      every §27 law seats on both compilers, every surface
      pinned; the native threads lane rides 0.3.0's N1.x.]

