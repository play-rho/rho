# Phase W — the production line (0.2.1; docs/production-plan.md is the law; after Phase H exit — status merged into this file 2026-10-06)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

The plan's own §2.1 table is the scope; this section is its TODO
mirror. Every item below lands on **both compilers** unless the
plan's §0.4 says otherwise (A4 optimizations may go self-side
first). The additive law (plan §0) governs everything.

The completed rows' full records moved VERBATIM into the W row
archives (row **D2**, 2026-10-12): pre-0.2.3 in
[`2026-10-01--10-05-w-rows.md`](../status-log/2026-10-01--10-05-w-rows.md),
the 0.2.3 series in
[`2026-10-06--10-08-w-rows.md`](../status-log/2026-10-06--10-08-w-rows.md) —
each `[x]` row below keeps a one-line pointer; ids, pins and
defect references resolve there.

## W.0 — hygiene and docs rows (plan §1.3, §12)

- [x] **W.FMT-BASE** `spec/formatting.md` §4.1's integer law — full record in the W row archives
- [x] **W.R1** Fix B1–B4 with their pins. [landed cf75fa1: B1
      run_paths' insertion-sort off-by-one + the new
      order-asserting fixture; B2 the strict `// exit:` pin law on
      both runners (strtol clamped, i32 wrapped — now identical
      refusals); B3 eprintf coverage + the freeze-audit post-tag
      section; B4 README 0.2.0 + audit counts. Also the §9 leg-2
      edit: suite counts discovered, not hardcoded]
- [x] **spec rows that rode the language waves** — syntax.md §5
      `for` + §7 arm_stmt + §2 block comments (W.R6/R7/R8);
      syntax.md §4.3 two-segment extern + target-neutral law
      (W.R10); type-system.md §12 `?` same-channel + ok_or law
      (W.R9); freeze-audit rows per landing (ok_or, eprintf,
      formatting.md); spec/formatting.md itself (8d61cd7).
- [x] **W.SPEC** The remaining plan-§12 law text: spec.md §10 the — full record in the W row archives (see the intro)
- [x] **W.R2** `fmt` short-block single-line law — landed 4756244
      (with defect 85, the tree re-fmt'd), **then withdrawn by
      R14** (8d61cd7): the 60-column fold is superseded, not
      extended. Recorded for history; the live law is R14.
- [x] **W.R6** `for i in a..b` / `for x in slice`, labels, both
      compilers; checker desugars to the handwritten index loop;
      leg 2f (for vs while byte-identical) proven. [landed 47b51b7]
- [x] **W.R7** Statements in match arms (`=> return e,` — the
      comma is the terminator, no `;`), both compilers, all fmt
      shapes. [landed 5770026]
- [x] **W.R8** Nested block comments wired to the comment side
      table, both lexers. [landed 5770026]
- [x] **W.R9** `Option.ok_or`/`ok_or_else` (E = string first cut —
      method-level type parameters do not exist; generic-E rides
      the 0.2.3 method-gparams wave, flagged in freeze-audit).
      [landed 5770026]
- [x] **W.T1** Static-dispatch law pinned on both sides (no
      non-kernel fn holds a `call_indirect`). [landed 84ebf23]
- [x] **W.R12** `std.time` — clock anchor + fake_clock_nanos pin +
      pure-integer Hinnant calendar + RFC3339 UTC format/parse;
      M11 byte-identical across compilers. [landed 1b76e42]
- [x] **W.R13** `std.rand` — SplitMix64 pinned byte for byte,
      explicit seed, no ambient entropy (seed_from_os rides the
      R10 anchor); M11. [landed 1b76e42]
- [x] **W.R10** Host FFI. Two-segment `extern` as a real wasm — full record in the W row archives (see the intro)
- [x] **W.R11** (landed 2026-10-06, both compilers): contextual — full record in the W row archives (see the intro)
- [x] **W.R14** `fmt` layout law: braces always break, no width — full record in the W row archives (see the intro)
- [x] **W.R15** `fmt` closure path — §3.1 made exception-free. — full record in the W row archives (see the intro)
- [x] **W.D7** (landed 2026-10-06, D7a + D7b; the `never` — full record in the W row archives (see the intro)
- [x] **W.R3** Escape analysis / frame-slot allocation (A4, M9: — full record in the W row archives (see the intro)
- [x] **W.R4** On-demand emission (M4). CUT 1 LANDED 2026-10-06 — full record in the W row archives (see the intro)
- [x] **W.R5** Bounds-check elimination on checker-proven cases — full record in the W row archives (see the intro)
- [x] **W.R16** THE INDEX/`LEN` UNIFICATION TO `usize` — the first — full record in the W row archives (see the intro)
- [x] **W.next (0.2.2)** std productivity wave (Vec/Map API + — full record in the W row archives (see the intro)
- [x] **W.next (0.2.3)** the big three: fixed ABI (§3, D29–D34),
      threads + capability gating (§4), traits/resources/Drop/
      Default/marker traits/derive (§5), `Clone` (moved here from the
      register: §3.4 keeps the ABI free of a generic deep copy and
      D11's vtable pointer is user-registered, so `Clone` is not an
      ABI dependency — but shipping `Drop` without it leaves every
      copy site hand-written), method-level type parameters (already
      promised by freeze-audit.md for the generic-`E` tail of
      `ok_or`; associated types sit on it), `become` + Iterator,
      intrinsics.v128 (intrinsics.native moved to 0.3.0, D6) —
      plan §2.3 governs. Expanded into slices 2026-10-07 evening
      (the working protocol's expand-before-start law); order is
      smallest-unblock-first. The ladder is `W.0.2.3a`–`j`, and its
      second slot is **tuples** — the 0.4.0 register's item 1, pulled
      forward (plan §2.3, D35):
- [x] **W.0.2.3a** method-level type parameters, both compilers. — full record in the W row archives (see the intro)
- [x] **W.0.2.3b** TUPLES — the register's item 1, PULLED FORWARD — full record in the W row archives (see the intro)
- [x] **W.0.2.3c** ARRAY TYPES `[N]T` — a language gap found by — full record in the W row archives (see the intro)
- [x] **W.0.2.3d** traits/resources I: `Drop` (plan §5.1 — the RAII — full record in the W row archives (see the intro)
- [x] **W.0.2.3e** traits/resources II: `Default` (§5.4), the — full record in the W row archives (see the intro)
- [x] **W.0.2.3f** `Clone` (A2 rider on the traits wave). — full record in the W row archives (see the intro)
- [x] **W.0.2.3g** the fixed ABI (§3): rho_obj header first-field — full record in the W row archives (see the intro)
- [x] **W.0.2.3h** threads + capability gating (§4): Shared[T]/
      Atomic[T], weak thread-affinity, `// concurrent: true`
      protocol, capability consts + the named host refusal.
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
- [x] **W.0.2.3i** `become` + the Iterator protocol with for-in. — full record in the W row archives (see the intro)
- [x] **W.0.2.3j** intrinsics.v128 (the SIMD minimal set). — full record in the W row archives (see the intro)
- [ ] **N1.0/N1.x (0.3.0)** the native backends become a scheduled
      release (plan §2.4) — see Phase N above.
- [x] **W.0.3.0a (0.3.0 window)** the field privacy law — LANDED — registered
      2026-10-24 (session 87, docs-first): fields package-private by
      default, `pub` opt-out, the four-lane refusal outside the
      declaring package tree (`type-system.md` §29). Both compilers
      enforce; std adopts the constructor surface wholesale
      (`Default` impls for Vec/Map/ByteBuf, the std.wasm
      builder/getter family); the tree migrates every cross-package
      field touch (~2,530 constructions, ~90 reads/writes). Pins:
      diag/field_privacy_{lit,access,pat} + the payload_field flip;
      canary re-pins ride the migration (deliberate emission
      change, same-commit law).
- [ ] **W.register (0.4.0)** the breaking register, now ordered and
      scheduled after native (plan §2.5, D35; promoted from the old
      unscheduled 0.3.0 register). **Item (1) tuples was PULLED
      FORWARD into 0.2.3 on 2026-10-07 evening — it is now
      `W.0.2.3b`** (pure A2, chain head, `Map` has no `entries()`
      without it, and the Iterator protocol is pair-shaped); it is
      still the chain's first link, so the items below keep waiting on
      it. In dependency order: (2) associated types (on
      the 0.2.3 gparams wave), A2; (3) `#[repr(C)]` by-value
      aggregates — needs #1 plus a D30/D34 opening (pointers-only
      today), A2 + D34 revision, and **recommended to move into
      0.2.x too** (2026-10-07 night: it is additive, its prerequisite
      is landing, the ABI is pointer-based by design so nothing waits
      on it, and it unlocks the most common C-interop shape after
      strings — pending an explicit D30/D34 revision);
      (4) `dyn`/trait objects — needs #3
      plus a **T1 revision** (T1 pins "no `call_indirect` outside the
      kernel", landed 84ebf23; §5.5 records static dispatch as an
      asset), A2 + T1 revision, and it **stays after native**: the
      T1 story is easier to argue once a second backend constrains
      indirect calls by a real ABI, and nothing in 0.3.0's remaining
      path needs `dyn`; (5) `std.regex`/`std.net`/`std.term`
      — after native, A3. NOT SCHEDULED: automatic `Ord` derivation
      (D27 keeps `Ord` non-derived, type-system.md §15 states "no
      lexicographic auto-derive"; a reconsideration item).

## TEST VELOCITY (registered 2026-10-11, session 36)

The wall-clock ledger of the feedback loop (measured on this
machine, unloaded):

- `make` + boot selftest: ~30s
- `rho test tests` (suites + corpus): ~9s
- `rho test libs/compiler` (the six battery files, gate leg 2b):
  ~297s SERIAL — battery_selfrun alone ~200s (67%); the rest:
  native 29s, wasm 26s, stmt 19s, front 16s, ir 8s
- `tools/native_diff.sh`: ~4:30 (docker run churn dominates —
  ~50 sequential container invocations at 3-5s each)
- full `tools/gate.sh`: rebuild + all legs

DONE (this session): gate leg 2b runs the six battery FILES
CONCURRENTLY (independent processes, no shared state — the
selfcli.txt collision is a rho-self-only law) — ~4:55 → ~3:20
wall; the floor is battery_selfrun itself.

THE LEDGER'S OWN ANSWER: 0.3.0's native target — the day the
self compiler compiles ITSELF natively, the interpreter tax on
every selfrun block disappears. Do not fight the interpreter;
finish the native path.

TODO items (in rough value order, none scheduled yet):
- W.TV1 — DONE (2026-10-12 session 38): battery_selfrun's 78
  blocks split into four contiguous-theme files — battery_selfrun
  (pipeline/behavior/comptime/consts/layouts/lowering, hosts
  self_run), _floor (the floor rows + the first fmt batch, hosts
  fmt_once), _opt (the W.R5 bounds-check proofs, hosts
  fn_decl_of/layout_key_of), _tail (fmt's later rows, the runner,
  symbols, W.R3, slice 11, hosts split_lines_t1). Each helper
  stays with its users; the other files `use
  battery_selfrun.self_run` (cross-battery use is the
  battery_stmt precedent — use does NOT pull test blocks).
  Measured: 26/26 in 56s, 20/20 in 47s, 10/10 in 79s, 22/22 in
  40s — the leg's wall drops from ~200s to 79s (the longest
  file), beating the ~80s estimate.
- W.TV2 — DONE (2026-10-12 session 38): native_diff's probe loop
  (13 fixtures x 2 arches, formerly 52 cold docker starts) batches
  into ONE container per arch — a generated driver script runs
  each binary's OUT pass (stderr discarded + the rc line) and ERR
  pass (stdout discarded) with @@ delimiters; an awk pass slices
  the records back out per (probe, arch) and the comparisons and
  FAIL messages stay byte-identical. The bespoke loops (the
  8-fixture corpus, the panic rows, the gates) keep their
  per-container form. Measured 66/66 rows green at 376s wall vs
  ~480s (~100s saved; the ledger's 2-3 min estimate was for the
  whole script — the remaining spawns are the bespoke rows').
- W.TV3 — DONE (2026-10-18 session 64) — ACHIEVED BY W.TV6, NOT
  BY A CACHE: the row's cost ("every battery invocation pays
  ~9-10s loading + checking the same libs/compiler graph") was
  measured to its root this session — 65% of a battery
  invocation's samples sat in the parser's accidentally
  quadratic end-line stamp — and W.TV6 removed it. Direct
  measurement after the fix: `rho check` of the whole
  libs/compiler graph (zz_selfcli.rho, the same module tree the
  batteries load) is **0.29s**; a 1-case battery_ir invocation
  is 0.65s (0.29 load+check + ~0.36 for the case's own
  emit/write/reload/interp run); the 9-case file 3.7s. The
  serialized check-graph cache is DECLINED with measurements:
  its ceiling was the replay cost, which is now sub-second —
  graph serialization (never cheap) would buy ~0.3s per
  invocation. A wasm-binary-level result cache was also sized
  and declined: each block case's entry module is ~1.9MB
  (on-demand emission still reaches most of the graph), so a
  battery set is ~1.5GB on disk for the same sub-second
  ceiling. The remaining battery wall time is the per-case
  pipeline (emit + wasm_write + wasm_load + the interpreted
  run) — that is real work, not replay; the selfrun batteries'
  cost is the interpreted run by design (the ledger's own
  answer: finish the native ring).
- W.TV4 — DONE (2026-10-12 session 38): `rho test … --timing` —
  each ok line carries the case's wall time (`[12.7ms]`, ms with
  one decimal; fork+exec noise makes ns granularity meaningless);
  the default output stays byte-identical (the gate's count
  parser reads only the last line, and the ok-line suffix is
  gated). Wrong-verb use refuses by name (clitest rows); boot's
  selftest carries them (2151 rows).
- W.TV5 — DONE (2026-10-18 session 64): `tools/cap.sh` — the
  protocol's "every test run is time-capped; no unbounded waits"
  law made structural at the shell level, for every dev command
  and trial run: the command is seated as its own process-group
  leader (perl `setpgrp` before `exec` — macOS ships no
  `setsid(1)`), a STREAM-SILENT watchdog TERMs then KILLs the
  whole group on expiry (a wedged runner cannot leak children),
  exit status is the command's own rc or 124 on timeout, and the
  cap domain is 1..60s by construction (the session's hard law).
  Tested by `tools/cap_test.sh` — five rows: rc passthrough,
  timeout within bound, group kill leaves no orphans, stdout+
  stderr passthrough, cap-domain refusal. The stream-silent
  watchdog law is pinned by its own defect find: a killed
  watchdog's orphaned sleep held a downstream pipe open ten
  seconds past every quick command (row 1 of the first green
  run) — the watchdog holds no fd on the command's streams.
- W.TV6 — DONE (2026-10-18 session 64): BOOT'S PARSER END-LINE
  STAMP WAS ACCIDENTALLY QUADRATIC — `p_stamp_end` recomputed the
  line number by rescanning the file text from offset 0 on every
  stamped node (O(file) per stamp, O(N·S) per parse); a 1-case
  battery_ir profile put it at 65% of the whole invocation (2775
  of 4238 samples in `mods_load`→`parse`). The self mirror never
  had the defect — `libs/compiler/parse/pexpr.rho` builds a
  `line_starts` table and binary-searches it (its own comment
  names the O(n^2) scan it avoided, H1.4). Boot converges to the
  mirror's law: P carries the line-start table (one O(n) scan
  per file, `p_build_lines`), `p_line_of` binary-searches, the
  stamp is O(1). BYTE-IDENTITY PROVEN pre/post fix: 622 tracked
  .rho files × (`--dump-ast`, `--dump-tokens`, `--dump-types`)
  byte-compared, zero diffs — the first A/B pass's 60 "diffs"
  were `mods_std_dir` resolving std/ relative to the BINARY's own
  path (the pre-fix copy sat in /tmp; both binaries seated in
  build/ → clean); canary byte-identical + sha256 pinned; fmt
  fixpoint green; selftest 2172/0 (a new `line_table_edges` row
  pins the search's edges: an offset ON a newline, a line's
  first byte, the last byte, one past the end, empty text, no
  trailing newline); `rho test tests` 346/346. MEASURED:
  battery_ir 13.1s → 3.7s (3.5x), battery_front ~16s → 13.9s,
  selftest 33.4s → 30.7s; `rho test tests` unchanged (~11s —
  small graphs never paid the quadratic); the selfrun batteries
  are unchanged by design (their cost is the interpreted RUN,
  not the load). TV3's own premise ("~9-10s loading + checking
  per battery invocation") is now 0.29s, measured directly by
  `rho check` over the same graph — TV3 is closed BY this row.
  battery_macho verified in 24 single-block slices under the
  session's 60s command cap (24/24; the whole file exceeds one
  cap — its blocks build whole native images through the
  interpreted self compiler).
- W.TV7 — DONE (2026-10-18 session 64): THE INTERPRETER'S ENV
  KNOBS WERE READ PER CALL — `getenv("RHO_CHECK_STACK")` sat on
  the wasm function-RETURN path of `wasm_run`'s loop: every
  interpreted call return paid a locked linear scan of the
  environment array (~33% of a selfrun battery's samples — 258
  of ~800 leaf samples in `__findenv_locked`, called straight
  from `wasm_run`). The same shape sat on EVERY host call
  (`RHO_TRACE_HOST` in `call_import`). Every env knob in
  interp.c now reads ONCE per process via the file's own
  `trace_on` lazy-static precedent (RHO_TRACE_LOAD, TRAP_DEBUG,
  TRACE_HOST shared by its two sites, CHECK_STACK, DUMP_MEM);
  semantics unchanged — the knobs still switch (verified live:
  RHO_CHECK_STACK=1 prints its [ret] rows, RHO_TRACE_HOST=1 its
  [host] rows). MEASURED (controlled, same day): selfrun_tail
  39.9s → 31.5s (-21%); selfrun_floor 47s (the session-38
  ledger) → 34.7s; `rho test tests` 10.7 → 9.5s; selftest
  2172/0. The remaining selfrun cost is the interpreter's real
  work (`step` dispatch, `push`) — the ledger's own answer
  stands: finish the native ring rather than fight the
  interpreter.

## The 0.3.x/0.4.0 additions — the runtime-surface register (2026-10-28, session 95, user directive)

- [ ] **W.rm (0.3.x, small) — THE io.remove SEAT**: std.io has
  read/write but no remove, so the fork-parallel build's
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
- [ ] **W.weak (0.3.x, additive) — WEAK REFERENCES LAND THE SPEC'S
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
  [THE VAR-NESTED WALL, MAPPED (session 114, 2026-11-02 — two
  boot cuts LANDED, the ladder's remaining rungs registered with
  their exact seats). THE PREMISE CORRECTED: session 113's sketch
  failure was never ONE wall — it is a LADDER of five, and self's
  side of it was mis-attributed: self's CHECKER always handled
  var-nested annotations (ty_gparamize recurses through app args
  and the weak/slice wrappers whole); self refuses at LOWERING
  (default$T over a bare var: "this element kind rides a later
  wave" — the make/elem-width lane's open-var case), and boot
  refused at CHECK through two defects now LANDED: (1) THE 'T'
  vs 'T' TRAP AT ITS ROOT — boot's check_annotation validated
  gparam names but LEFT THEM the raw nullary TY_APP path
  ("generic-context tvars pass through untouched", the body
  walker's own words), so ty_eq against the signature's TY_VAR
  refused render-identically: `let y: T = v;` in a generic body
  errored "'T' but the initializer has type 'T'" — the simplest
  generic fn with ANY tvar annotation, not weak-specific at all.
  The fix rewrites the tvar IN PLACE (both walkers — the decl
  pass's check_annotation and the body pass's check_annotation_pub,
  which also never recursed into app args, so Vec[weak[T]]'s T
  was never even reached). (2) THE WANT-BLIND RET — ck_subst_ret
  recovered a call's tvar bindings from ARGS only; a zero-arg
  method call inside a generic body (Vec.default() at annotation
  Vec[weak[T]]) left the element open and the ret read 'Vec[T]'.
  The want now threads through all four call sites and unifies
  the substituted ret (boot picks the instance up through
  the wrapper; the template ctx passes the generic fn to the
  emit whole, the clone's re-check binding the concrete types).
  PINS: tests/lang/generic_annotation_test.rho (the tvar row,
  both roads green — the nested-weak rows ride behind the walls
  below, named in the fixture's own comment). THE REMAINING
  RUNGS, seats exact: (3) BOOT'S ck_unify NEEDS ENTRY-DEREF — a
  bound var denotes its binding: the receiver's self-unify binds
  push's T := weak[T'], and the later ARG unify of T-vs-T reads
  ty_eq(weak[T'], T) structurally — the render-identical
  'weak[T] vs weak[T]' refusal (proven by instrumented trace,
  sym_eq=1 on the elems); the fix shape is deref-at-entry with
  cycle guards, and the first attempt HUNG the checker (the
  occurs-check discipline is the real work — a binding chain
  through the recursive arms, not the 8-deep deref loop);
  (4) LANDED session 114's window tail (2026-11-02): self's
  associated-call §25 want-rebind gained boot's TEMPLATE GUARD —
  inside a generic body the rebind skips the registration (the
  ret's Self takes the want's shape via ty_gsub; the clone's
  re-check seats the concrete instance), and default$T never
  registers — the generic_annotation fixture's vec_mk row rides
  both roads green; (5) THE ZERO-ARG FREE-FN WANT —
  mk() at want Vec[weak[Inner]] reads "cannot infer": the §25
  want-rebind requires the fn's OWNER (associated ctors), a free
  generic fn has none — the ret-unify arm of the landed (2) is
  the shape, wired at pick_overload's !bound branch. The WeakVec
  family unblocks when (3)+(4) land; (5) is the ergonomic rung.
  THE RUNG-(5)+(3) COUPLING, found flying (5) on both roads and
  reverting green: boot's owner-less want-rebind LANDED EASILY
  (pick_overload's !bound branch ret-unify — vn6/za green within
  minutes) but SELF's twin needs NODE PLUMBING the window could
  not carry — self's lowerer re-derives a call's instance from
  its ARG TYPES (zero-arg calls have no signal; the want-bound
  instance must ride the call node — a new checker-to-lowerer
  surface), and without it self checks the call green then dies
  at lowering ("the generic instance of 'mk' was not registered
  — checker/lowering drift"), a WORSE refusal than the clean
  "cannot infer". Reverted both sides for parity. AND the
  rung-(3) coupling proven on self in the same hour: giving
  self's unify_into the missing Weak arm (its fallthrough
  same() refused weak[T]-vs-weak[Concrete] — boot's ck_unify
  recurses) immediately REGRESSED vn4's push — the arm reaches
  the same bound-var conflict boot hits (the receiver binds
  T := weak[T'], the later T-vs-T reads same(weak[T'], T)
  structurally). The Weak arm and the deref discipline are ONE
  cut; landing the arm alone breaks the push that works today
  through the permissive fallthrough. THE RUNG-(3) ROOT, found
  flying the occurs-check patch and reverting green: THE
  SUBSTITUTION MODEL IS NAME-KEYED and same-named caller/callee
  tvars ALIAS — push's T and the enclosing generic's T are
  distinct variables sharing one name, and the subs table cannot
  tell them apart. The deref patch alone HANGS (the binding
  chain regresses through the recursive arms); the deref +
  occurs-check patch REFUSES THE LEGAL BINDING T := weak[T] (the
  occurs check reads the caller's same-named T as the callee's
  own — the false self-reference), regressing the want-driven
  default to 'Vec[T]' at the annotation. Either failure mode
  names the same root: the rung needs VARIABLE IDENTITY beyond
  names — alpha-renaming at instantiate or id-carrying tvars —
  a checker-core rework in the S1.3 scale, not a unify patch.
  Both flights reverted green; the baseline holds.]
  [A THIRD FIND registered (session 106, pre-existing — proven on
  HEAD before the cut's own changes): `Vec.set` over a weak[T]
  element LEAKS the new value's target — after `v.set(0,
  weak.from(t))` and one peek through the stored view, the source
  binding's overwrite leaves the old target ALIVE (a parked +1
  rc; the push-store twin is correct — the same peek over a
  pushed view reads dead). Minimal repro: two Inner bindings, a
  Vec[weak[Inner]], set-then-peek-then-overwrite reads
  still-alive where the let-bound twin reads dead. The seat is
  set's element-store value handling for managed VALUE kinds
  (the store's keep rides the rc lane where the weak lane owes
  wrc); it joins CUT 2(b)'s defect queue beside the enum-payload
  release hole. WAT-CENSUSED the same session: the leak is ONE
  parked rc per peek — the minimal pair (identical except one
  intervening `match v.items()[0].get()` between the set and the
  source's overwrite) counts main's kernel calls at retain
  12/release 12 (net rc 0, the target never dies) vs the no-peek
  twin's 9/10 (net -1, the death lands) — the peek-keep's release
  at the match's tail does not reach every arm exit (emit_enum's
  peek_keep block; the candidate fix is the per-exit release, or
  the per-Some-arm keep the kernel comment already names as the
  leak law's alternative). The set-alone twin reads dead (the
  block lingers wrc-pinned, the view correctly reads None) — the
  rc leak needs the peek, the wrc parking needs the set's skipped
  old-element release (ty_is_rc(weak)=false skips the
  wrelease lane): TWO distinct accounting holes in one shape.]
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
  [THE READ-SIDE QUESTION REGISTERED (session 113's closing audit,
  2026-11-02): the weak-element READ road yields a BORROW where
  the rc road retains-on-read — emit_index's plain-load else (and
  self's twin) never wretains a weak element read, while rc
  element reads take k.keep_of (and discarded TY_WEAK temps
  already WRELEASE at emit_discard_value). The shape this leaves
  unbalanced: v.set(0, v.items()[0]) — the store's old-view
  release (tonight's arm) has no matching read-side wretain, so
  the self-store under-counts wrc by one, the premature-reclaim
  class; and any DISCARDED weak element read temp double-
  decrements unless reads retain. NOT runtime-proven tonight (the
  reuse that would expose it is nondeterministic; the census tool
  below is the prerequisite witness). THE DESIGN ROW: which side
  is the law — wretain-on-read (the rc road's symmetry, the
  likely answer) with the churn cost measured, or borrow-reads
  with the discard lane narrowed; decide docs-first with the
  census in hand, then land with a self-store fixture pinned
  whole. THE CENSUS, TAKEN
  (the same closing hour, the tool's first live use): a two-read
  fixture (one bound element read, one discarded temp, a get-
  peek) counts read_two at wretain=1 / wrelease=7 on the self
  road — NET MINUS SIX wrc per call, a live under-count far past
  the self-store question (the suspected seat: the []weak SLICE
  VALUE's death — items() returns a borrow whose discard lane may
  be treating the slice's element kind as a weak VALUE, releasing
  per death what no read retained; the bound read and the temp
  both flow through items()). The design row now carries numbers:
  the read road must be census-balanced (wretain == wrelease over
  any fixture) before ANY read-arm law is chosen; the under-count
  is leak-class (wrc negative through the unsigned gate — blocks
  never reclaim), not use-after-free, per the reclaim gate's
  arithmetic.
  THE CENSUS TOOL
  LANDED (same session): tools/watcensus.py — per-fn kernel-call
  counts over a .wat (or --totals), owning both index traps
  (imports first in the index space; suffix-based fn matching);
  proven on tonight's own historical pair (Vec.set k.wrelease
  1→2, the set-hole arm's one call, one line each, no greps). THE COVERAGE BATCH beside this registration (same
  session): native104 gains the directory-refusal and over-cap
  fail-cell rows (the live column through the re-minted child,
  11,674,928 bytes); weak_keep_exit gains the CONTINUE path (the
  jump release's to-header branch) and the NESTED-peeks row (the
  keep-band discipline — the inner join releases the inner keep
  first); both roads' bumps AGREE at 66656 (the roads converge on
  this fixture); the battery row re-pinned.]
  [THE READ-ARM LAW DECIDED docs-first (session 114, 2026-11-02,
  the census re-taken and EXTENDED — the scoping found a second,
  larger defect beside the registered one). THE DECISION:
  **wretain-on-read** — weak element reads and weak field reads
  retain into their destination exactly as rc reads take
  k.keep_of today, the local-read lane's own precedent (boot
  emit.c's path-read: "a weak binding: one lane, and wretain
  replaces the push — the copy owns a wrc +1"; §1.4's pure-local
  law: copies retain wrc). The borrow-reads alternative (narrow
  the discard/death lanes to read-provenance) is REJECTED: the
  emit layers carry no provenance for read-bound vs constructed
  values, and the uniform law is the rc road's own discipline.
  THE SEATS, census-proven on both roads (the probes: one bare
  weak element read `v.items()[0];` counts boot wretain=0 /
  wrelease=1, self 0/0; a bound read + a get-peek scrutinee each
  under-count one more; the field read `h.w` into a binding
  counts 0/1 on both roads): boot emit_index's plain-load else
  (emit_str.c — the TY_WEAK case is missing where rc takes
  keep_of), boot ND_FIELD's tail keep (emit.c — the is_rc keep
  has no TY_WEAK twin), self low_index's scalar tail (lower.rho —
  is_rc Retain, weak bare), self low_field's scalar tail (the
  same twin). THE SECOND DEFECT the scoping forced live, now
  REGISTERED as its own cut: **SELF'S BARE-STATEMENT DISCARD IS
  MISSING WHOLE** — lower.rho's ExprStmt runs `let _ =
  low_expr(...)` with no release lane, and the defer-replay arm
  of pop_scope_effects carries the same hole; boot's
  emit_discard_value releases managed discards (rc drop, buf
  srelease, fn box release, weak wrelease), so self LEAKS every
  bare-discarded managed value and the roads' bytes DIVERGE on
  the shape (runtime-proven: a Vec[Inner] bare element-read
  statement counts drops=1 on boot, drops=0 on self — the read's
  keep leaks; a bare `format(...)` statement sreleases on boot
  and leaks its block on self, wat-censused). No standing row
  caught it because no fixture discards a managed value bare —
  the shape now gets its own witness. THE CENSUS LAW'S OWN
  CORRECTION (found reading take's wat): fns with early returns
  carry DUAL-PATH tail emission (the return-path unwind AND the
  fall-through cleanup — one executes), so static per-fn release
  counts may lawfully exceed retains; the balance witness fns
  are written single-path (no weak params, deaths in-body) so
  static == dynamic and wretain == wrelease is exact. CUTS: (1)
  the self discard seat (the parity heal, its own commit, the
  drops witness green both roads); (2) the read arm whole (the
  four seats, one commit, census balance + behavioral fixtures
  both roads). The scrutinee/peek tail, the bind deaths, and
  boot's discards already release — the reads gaining their
  retain is the whole change.]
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
  [CUT 2's enum-payload half REGISTERED docs-first 2026-10-31,
  session 104 — THE S1.3 RETIREMENT: the ownership lattice, the
  cut ladder, and the one-consistency argument that makes the
  ladder safe to walk one rung at a time. THE ROOT: S1.3's parked
  law (0.1.0, fix 11; emit_str.c's own comment — "enum rows are
  BORROWS: no read ever takes a payload +1, so no death site may
  release one — cells and bindings just leak their ctor-absorbed
  +1s") — reproduced fresh this session: a let binding owning
  Option.Some(Inner{…}) dies through a consuming match and the
  payload's Drop hook NEVER runs (drops=0; the probe lives at
  /tmp until the fix lands — a red pin cannot join tests/).
  THE ONE-CONSISTENCY ARGUMENT (why per-site cuts cannot double-
  release): under S1.3 every payload READ is a borrow, so the
  ONLY +1 in existence is the constructor's absorbed one, owned
  by the enum value itself; an enum value dies at exactly ONE
  seat (its binding's scope end, an overwrite's old-value death,
  a field/element death, or a param death) — releasing at any
  subset of seats is exactly-once per value, and every seat
  added only turns a leak into a free, never a double release.
  **THE ARGUMENT'S HOLE, found by CUT 1's own first flight
  (2026-10-31, reverted green the same hour): the argument holds
  per VALUE but copies ALIAS the value** — a let copy, a param
  pass, a return move are raw LANE copies under S1.3 (no retain
  anywhere), so one absorbed +1 serves two bindings and BOTH
  death sites release: json_test trapped unreachable and
  props2_test trapped out-of-bounds (the freed block reused,
  then freed again — rc going negative through the free list).
  The probe itself was green (drops=1, the bump fell to 65712)
  and three bump pins moved lawfully — the corruption hides in
  the COPIES, exactly the class the ladder must own. THE LAW THE
  FLIGHT TAUGHT: the retirement is ATOMIC — retain-on-copy (the
  tag-dispatched retain twin: let copies, param passes, return
  moves, field/element stores, the match scrutinee's parking)
  lands in the SAME cut as release-at-death, on both roads, or
  not at all; there is no sound smaller first step. The value is
  an INLINE LANE ROW (tag + payload lanes in locals, no heap
  cell), so both walks are INLINE EMISSION (the tag compare
  chain; k.release/k.retain per ref lane — no new runtime seat).
  THE LADDER, re-cut after the flight: CUT 1 the CONVERSION
  WHOLE (retain-on-copy + release-at-death on both roads, the
  probe + the re-pinned bumps + the canary re-pin its
  acceptance); CUT 2 the match scrutinee's own death and the
  overwrite old-value seat (the conversion makes them sound);
  CUT 3 the struct-field and Vec-element deaths (the walker
  family already walks payloads tag-driven for eq/hash — the
  retain/release pair joins the family); CUT 4 the fn-return
  tail audit, S1.3's spec retirement (the §1.1/§1.4 amendment),
  and THIS ROW's closure: the cycle fixture moves off its Vec
  workaround onto Option, the RC re-measure runs weak- and
  release-aware, and the 48-byte Vec buffer divergence stays the
  registered emitter follow-on. BYTES: the canary seeds carry
  Option — CUT 1 moves them (one lawful re-pin of
  seed.wasm/seed.self.wasm + shas, legs 2f/3 + the parked-child
  divergence re-flown; NOT per-cut). Acceptance per cut: the
  probe's drops=1 + the bump's fall pinned on both roads
  byte-identically, battery_ir + battery_native whole (json and
  props2 the conversion's own canaries-in-flight), the canary
  re-pin once, and the strong-cycle twin re-pinned where its
  numbers move. The probe parks at
  /tmp/enum_payload_release_probe.rho until CUT 1 lands (a red
  pin cannot join tests/).]
  [THE CUT-1 SITE INVENTORY (session 114, 2026-11-02 — the
  scoping cut, docs-first; ~14 sites per road, each named for
  the conversion's two arms). THE COPY SITES (gain the
  tag-dispatched retain — a tag-compare chain over the enum's
  ref-payload variants, k.retain per ref lane, INLINE at the
  seat): C1 the ND_PATH read of an enum binding (emit.c's
  path-read tail — lanes push bare today, S1.3's own borrow
  comment sits at emit_value_release); C2 the ND_FIELD read of
  an enum-typed field (the multi-slot row push); C3
  emit_index's enum-row element read (emit_str.c's lane-row
  walk); C4 the call-site ARG copies (enum args park lanes
  bare); C5 the RETURN move (the value parks its lanes, no
  retain); C6 the enum-valued field store (struct literals and
  assigns); C7 the enum-valued element store (emit_str.c's elem
  store); C8 the match scrutinee's parking (emit_enum's seat);
  C9 the let-copy init (rides C1's read). THE DEATH SITES (gain
  the tag-dispatched release): D1 the binding scope end
  (enum-typed locals ALREADY TRACK — scope_track's TY_APP arm —
  but emit_value_release is a no-op for them today); D2 the
  overwrite old-value death; D3 the field/element deaths (the
  walker families — the eq/hash walkers already walk payloads
  tag-driven, the retain/release pair joins them); D4 the param
  death (the callee epilogue). SELF's twins: the low_* seats
  (path/field/index reads, call args, return, stores, scrutinee
  park) and the bind-death/param-death replays. THE VERIFICATION
  PLAN for CUT 1's flight: the probe green both roads; the
  census per-site (retain/release counts over a copy-heavy
  fixture BEFORE the flight, the conversion's +N sites counted
  after); battery_ir + battery_native whole; the canary re-pin
  once (the seeds carry Option) with legs 2f/3 and the
  parked-child divergence re-flown; json_test + props2_test as
  the copy-aliasing canaries (the argument's hole class). THE
  SCOPE VERDICT: this is the S1.3-scale rework the row always
  named — ~28 sites across both roads plus the inline
  tag-dispatch helper; the session's window after the read-arm
  arc did not open it (the rung-3 root finding above consumed
  the deep-checker budget), and a rushed half-conversion
  reverts (the 2026-10-31 flight's own lesson). The inventory
  stands as CUT 1's map.]
- [ ] **W.ffi-native (0.4.0, rides W.register's #[repr(C)]) — THE
  NATIVE C-ABI LANE**: W.R10 landed the wasm road's host FFI; the
  native road has none. Rides `#[repr(C)]` (already ordered in
  the W.register row): C-layout aggregates by value across the
  boundary, `extern "C"` declarations binding dlopen'd symbols
  (dlopen/dlsym/dlclose seats following the NATRUN syscall-seat
  conventions), the varargs tail (amd64 `al`), and the FFI
  whitelist's capability/thread interlock (the wasm lane's own
  law mirrored). Acceptance: a fixture calls libsystem's strlen
  AND a C-compiled helper dylib on both the mac and linux rows;
  every unmappable C type refuses BY NAME (the zero-UB promise
  holds at the boundary); refusal texts pinned both roads.
- [ ] **W.ulc (0.4.x) — USER-LEVEL CONCURRENCY, PROFILE-FIRST**:
  the landed threads (0.2.3h) are OS threads; user-level
  scheduling is a different animal and gets threads' own
  treatment — the profile law written DOCS-FIRST before any code:
  the stack-switch primitives (per-platform asm seats on all
  three native lanes), the scheduler shape (cooperative yield vs
  work-stealing — decided by the profile, not by fashion), the
  interaction table with the RC kernel (a switch point is a
  release point), the fuel law's native-lane answer, and the
  relationship to the fork-par compile lanes (process-parallel
  compilation stays fork; ulc is for programs). Registration
  only; nothing starts before the profile row is green.
