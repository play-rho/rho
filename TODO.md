# rho — the roadmap

Work started 2026-09-27. This file is the binding index for the rho
language toolchain in this repository: the protocol every phase obeys,
the map of the phases, the six open rows, and where the session log
lives. **The roadmap is split** (row **D1**, 2026-10-11) — this file
was a 9,107-line monolith, which had grown past the point where a row
could be found or edited; each phase now owns a file under
`docs/roadmap/`, and the session log under `docs/status-log/`. Row ids
are unchanged, so every commit message and code comment that names one
still resolves (`grep -rn '<id>' docs/`).

## The map

| phase | version | file | status |
| --- | --- | --- | --- |
| Phase 0 — fresh start | — | [`docs/roadmap/phase-b-boot.md`](docs/roadmap/phase-b-boot.md) | done (T0.1–T0.4) |
| Phase B — boot, the rho → wasm compiler in C11 | 0.1.0 | [`docs/roadmap/phase-b-boot.md`](docs/roadmap/phase-b-boot.md) | done |
| Phase F — freeze and 0.1.0 | 0.1.0 | [`docs/roadmap/phase-f-freeze.md`](docs/roadmap/phase-f-freeze.md) | done |
| Phase S — the standard library | 0.1.x | [`docs/roadmap/phase-s-stdlib.md`](docs/roadmap/phase-s-stdlib.md) | done |
| Phase H — the self-hosted compiler | 0.2.0 | [`docs/roadmap/phase-h-self-host.md`](docs/roadmap/phase-h-self-host.md) | done |
| Phase P — rho-pkg | 0.2.x | [`docs/roadmap/phase-p-pkg.md`](docs/roadmap/phase-p-pkg.md) | done |
| Phase E — LSP and plugins | 0.2.x+ | [`docs/roadmap/phase-e-lsp.md`](docs/roadmap/phase-e-lsp.md) | done |
| Phase N — native backends | 0.3.0 | [`docs/roadmap/phase-n-native.md`](docs/roadmap/phase-n-native.md) | N1.0 done; **live** (N1.x) |
| Phase W — the production line | 0.2.1+ | [`docs/roadmap/phase-w-production.md`](docs/roadmap/phase-w-production.md) | **live** (W.register; 0.2.3 closed 2026-10-19) |
| Phase W.0.2.4 — the inference & preservation ladder | 0.2.x | [`docs/roadmap/phase-w-0-2-4.md`](docs/roadmap/phase-w-0-2-4.md) | done |
| Phase W.0.2.5 — the pattern-family conformance completion | 0.2.x | [`docs/roadmap/phase-w-0-2-5.md`](docs/roadmap/phase-w-0-2-5.md) | done (landed 2026-10-20) |
| Phase W.0.4 — the 0.4.0 register: the closing window | 0.4.0 | [`docs/roadmap/phase-w-0-4-register.md`](docs/roadmap/phase-w-0-4-register.md) | **live** (registered 2026-11-10; A/B/C/F + G1–G5 + D1 landed; W.0.4.0h CLOSED 2026-11-21 — the decisions EXECUTED 2026-11-14 (the Map key SNAPSHOT, the row's one ACCEPT, landed with its migration audit) and row 7's executable C-ownership/callback pin closed with D2d cut 3's fixture; D2 OPEN — D2b cuts 1-3 landed 2026-11-14 (the mac C lane: extern "C" + the dyld stub/GOT/bind machinery; data_ptr + strlen; the --dylib rows + the C-compiled helper dylib) + D2c cut 1 landed 2026-11-14 (the dylib artifact) + D2c cuts 2-3 landed 2026-11-15 (the runtime init seat: __init_offsets at load, the __DATA base cell, per-export thunks — runtime-using exports E2E; the generated header: <stem>.h beside the artifact, the scalar-seat type map, the non-scalar refusal; externs inside the dylib: one dyld-info for bind + trie, the shared __DATA page, transitive-load E2E); D2b cut 4 landed 2026-11-16 (the static-link READER: the ar container, the ranlib table, the Mach-O object — probe-pinned against the host clang/ar, the battery's synthetic bytes + the smoke's live leg) + D2b cut 5 landed 2026-11-17 (the relocation ENGINE: branch26/page21/pageoff12/unsigned + the resolver, the range law + the link-lane name law) + D2b cut 6 landed 2026-11-18 (SELECTION + PLACEMENT: the pull/no-pull/duplicate/first-row laws, the segment seat, placed_syms, the field-type scope law registered) + D2b cut 7 landed 2026-11-18 (THE PREBOUND GOT: plan_got's first-reference band, the slot-addressed GOT_LOAD patches 5/6 probe-pinned) + D2b cut 8 landed 2026-11-18 (THE IMAGE BANDS: build_bands' patched bands + the band-base law) + D2b cuts 9a/9b landed 2026-11-18 (THE STATIC MERGE E2E: the writer's prebound seats + the driver's two-run law, the miss-fallback, the __LD drop law, the PIE rebase law with ld's own do-opcode — --static answers live through clang/ar archives beside the dyld binds) + D2b cut 10 landed 2026-11-18 (THE UNSIGNED REBASE ROW: a width-8 UNSIGNED row's word rides the rebase stream; THE TAIL-FIT SEAT LAW + THE N_VALUE LAW — two latent defects the row's first exec flight healed) + D2b cut 11 landed 2026-11-18 (MULTIPLE --static CONTAINERS: the container concat, the order law, the indexed law); E1 CLOSED 2026-11-19, E2 CLOSED 2026-11-20; D2-LNX cuts 1-3b landed 2026-11-20 (the musl imports/dlsym seat, the .so artifact + THE LOAD-TIME BINDING with the lazy-init thunks on BOTH ELF roads, the generated header — cut 3b closed; the register's open-rows' landed records archived at the 2026-11-20 soft-cap cut); D2-LNX cut 4 landed 2026-11-21 (4a the ELF static-link reader, 4b the ELF-to-mach normalization — one engine, two object formats, 4c the static merge E2E — exit 62 under docker arm64) + D2-LNX cut 5 landed 2026-11-21 (THE C VARIADIC TAIL — the extern "C" annotation's trailing `...`, the call's extras as C scalars, the platform's own variadic classification: the PCS's unified classes on arm64-linux, THE AL LAW on amd64; the mac road refuses the tail by name — Darwin's PCS stacks it, its own later row; battery_elf_dyn 11/11, the smoke's n148 legs both ELF roads); D2-LNX CLOSED 2026-11-21 — the registered ladder (cuts 1-5) whole; D2d cuts 1-2 + 5 landed (the panic boundary, the bounded resolver, the variadic tail) + D2d cut 3 landed 2026-11-21 (THE CALLBACK SEAT — `fn_sym`, the callee-saved base law, the `SymAddr` IR op its own live edge, libc qsort into the rho comparator on the mac road + both ELF roads under docker, the dylib-artifact road's named refusal) + D2d's MAC VARIADIC row landed 2026-11-21 (the stacked band — the C lane's last named refusal retired); D2f cuts 1-2 landed 2026-11-21 (the real-library row: alpine's own libz through the GNU-hash dep reader on both ELF roads; THE RUST CONSUMER — the dylib links through #[link] extern "C", LD's stricter linkedit law healed); D2e cuts 1-2 landed 2026-11-21 (LINK METADATA — the <stem>.pc twin beside every header; THE RUST BINDING TWIN — the generated <stem>.rs module, include!'d + compiled + run in the smoke's leg 4b; cut 3's cross-matrix half landed 2026-11-21 as gate leg 2m — the two standalone smokes capped) + D2e cut 3's locking half landed 2026-11-21 (THE .pc-LOCKING ARC — rho.toml's [native] rows, dylib= or pc=, the soname row deriving the library; rho.lock's [[native]] rows with the content sha256; `rho pkg build --target=native-*` threading the derived --dylib through boot's own CLI channel + the hermetic digest law; D2e CLOSED whole); + THE DYLIB-CALLBACK ROW landed 2026-11-21 (fn_sym on the dylib road — the driver IR scan + the band builder callback thunks + the mint re-point at the thunk; ptr[T] export params seated against the check graph; native152 + the smoke leg 7); + THE MAC SYSTEM-DYLIB ROW landed 2026-11-21 (the by-name fallback, libSystem generalized to a named cache-only library — --system-dylib= rides the mac lane, no file read; the libz vertical proof on the host via the smoke's leg 8; + THE SANITIZER ROW landed 2026-11-21 (session 181, D2f cut 3: the design doc's item-6 cross-check — both consumers re-compiled under ASan+UBSan as the dylib smoke's leg 9 — and the row's first flight EXPOSED AND HEALED a real ABI defect: the dylib thunk parked x27/x30 alone while the kernel bodies burn x19-x28, so any host keeping callee-saved state across a rho callback was silently corrupted; the thunk now parks the complete AAPCS64 callee-saved set, rows 44 -> 116 bytes, both arm64 dylib roads — the %p variadic crash was the same root; D2 CLOSED WHOLE); G6 OPEN — the evidence line whole and final (gate #4 GREEN on the post-fixpoint tree 2026-11-22 13:12:57→13:52:35, 39m38s, zero red legs; the superdiff on its registered expectation 640 pass / 5 registered-red / 19 harness skips), the release itself HELD 2026-11-23: the ring child's flight died at its wasm fuel ceiling — 2^44 instructions exhausted 03:19, mid-lower at the last module (isel_emit_arm64, 1815 fns in), no artifact; the 13h cap had killed only the sh wrapper at 02:52:44, the interpreter flew on as the orphan the contingency names — so per its own orphan-dies branch the deferred five LANDED as 0.4.x-dev commits (2026-11-23, W.0.4x.diag5, five commits self-side alone; the stock superdiff final 650/0/19 — the five healed + the five new fixtures) and the ring relaunches with the fuel heal (leg 2's RHO_FUEL rides RHO_RING2_FUEL, 2^46 at the relaunch; the five's edits moved the vintage, so the consult re-runs cold — its ~20-minute check phase re-rides) before the window end; **2026-12-03 update**: the 42h interpreted ring child stalled 19h silent before `native: rewrites` and was killed — the tree is unfrozen, and G6's ring now rides **W.runner**'s `wasmtime` fast path instead of an interpreted multi-day flight) |
| Phase W.0.5 — the portability line: windows | 0.5.0 | [`docs/roadmap/phase-w-0-5-windows.md`](docs/roadmap/phase-w-0-5-windows.md) | registered (2026-10-28) |
| Targets — identifiers, roads, gate tiers (platform) | — | [`docs/targets.md`](docs/targets.md) | registered 2026-11-24; one row per target |
| Phase PERF — the performance line | continuous | [`docs/roadmap/phase-perf.md`](docs/roadmap/phase-perf.md) | registered 2026-11-24; **no end target**; optimization rows start after W.R19 stabilizes, while W.R20's platform prerequisites may land first (§6); P3 cut 4 (the release fast-path fold, session 207) landed 2026-11-30 — hashwalk −5.7% compiled, the ≤1.5x-rust bar holds 4/4 at the re-take; P5 cut 2 (the fill's word lane) landed 2026-11-30 — the one fill body every append/cat/copy/make rides goes 8-byte wide, textparse −5.7% compiled / −12% interpreted, the sb-fusion probe retired on its own measurement; the official line re-took 2026-12-01 at the settled host — n-body 1.2x, json 1.2x, hashwalk 1.4x, textparse 1.1x, the four bars hold |
| Phase D — the documentation restructure | — | this file, below | done (D1–D3) |
| the session log | — | [`docs/status-log.md`](docs/status-log.md) | live file: [`2026-12-06-session-220.md`](docs/status-log/2026-12-06-session-220.md) |

## The open rows

The product rows now open (W.0.3.0a landed 2026-10-24, session 87;
the count is never hard-coded again — the rows below are the
count). The full row — the pins, the acceptance,
the landed slices — lives in the phase file; this is the map onto them.

- [x] **N1.0** — the native backends' internals (regalloc, ABI
      tables, asm infra, the arm64 + amd64 integer/float ISels,
      the driver legs, the differential native leg). DONE
      2026-10-13 (closed out in session 46): slices 1–11 on both
      ISAs, the row surface (R1), the io syscall family + the
      cross-module `use std.io` call (R3), the walker width law
      (R4), the row seats' slot counting (R5 — `io.read_file`
      runs whole on both ISAs), the aggregate fmt walk with the
      tuple-materialization parking fixes (R6 — tuples and
      arrays render in both fmt lanes, byte-identical on all
      four roads), and the close-out review (the float->int cast
      gate's class-confusion defect fixed and pinned).
      → [`docs/roadmap/phase-n-native.md`](docs/roadmap/phase-n-native.md)
- [ ] **N1.x** — arm64-mac (Mach-O + ad-hoc codesign), amd64-linux and
      arm64-linux (static ELF, raw syscalls), own assemblers,
      `std.native…` consumed through rho-pkg, and the self → native
      ring as a time-capped CI step. → same file
- [x] **W.next (0.2.3)** — the big three: the fixed ABI (§3, D29–D34),
      threads + capability gating (§4), traits/resources/`Drop`/
      `Default`/marker traits/derive (§5), method-level type
      parameters, `become` + Iterator, intrinsics.v128 — expanded into
      slices, each its own row in the phase file.
      → [`docs/roadmap/phase-w-production.md`](docs/roadmap/phase-w-production.md)
- [x] **W.0.2.3h** — threads + capability gating (§4): `Shared[T]` /
      `Atomic[T]`, weak thread affinity, `// concurrent: true`,
      capability consts and the named host refusal; the type-system
      laws settled docs-first (session 21).
      → same file
- [x] **W.0.2.5** — the pattern-family conformance completion:
      string literal patterns (§7's literal class) and struct
      patterns (§7's struct_pat, fully specified) — both parse and
      check in both compilers and refuse at EMIT in both, with
      stale wave names and no owning row until this registration
      (found session 72's coverage sweep; the freeze-audit §7
      claim for struct patterns corrected with it). Both slices
      LANDED 2026-10-20 (session 73) — emit seated in both
      compilers, both roads byte-compared, four finds fixed on
      the way (the generic binder's raw 'T', the self
      exhaustiveness silent-false, the string scrutinee's
      single-lane park, and the pre-existing nested or-binder
      0-placeholder defect — the join now threads through every
      nested walk).
      → [`docs/roadmap/phase-w-0-2-5.md`](docs/roadmap/phase-w-0-2-5.md)
- [x] **N1.0/N1.x (0.3.0)** — the native backends became a scheduled
      release (plan §2.4): the tag **v0.3.0** cut 2026-10-28
      (98c2982). → the Phase N file
- [x] **W.0.3.0a** — the field privacy law rides 0.3.0's breaking
      window (registered 2026-10-24, session 87, docs-first):
      struct fields are package-private by default, `pub` on the
      field is the opt-out, four touching lanes (read, write,
      literal naming, pattern binding) refuse by name outside the
      declaring package's directory tree (`type-system.md` §29);
      both compilers enforce byte-identically; std moves wholesale
      to the constructor surface (`Vec`/`Map`/`ByteBuf` `Default`
      impls, the `std.wasm` builder/getter family) and the tree
      migrates off every cross-package field touch.
      → [`docs/roadmap/phase-w-production.md`](docs/roadmap/phase-w-production.md)
- [ ] **W.register (0.4.0)** — the breaking register, now ordered and
      scheduled after native (plan §2.5, D35): tuples (pulled forward
      to `W.0.2.3b`), associated types, `#[repr(C)]` by-value
      aggregates, `dyn`/trait objects, then `std.regex`/`std.net`/
      `std.term`. Every in-window item landed through the
      W.0.4 register (associated types, `#[repr(C)]`,
      `dyn`/trait objects, `std.regex`); `std.net`/`std.term`
      stay re-pointed at their own later windows per the
      register's deferrability rule; the register's own cell
      rides G6's release cut (HELD 2026-11-23 on the
      interpreted ring; unfrozen 2026-12-03, now rides
      `W.runner`'s `wasmtime` fast path).
      → the Phase W file
- [x] **N1.d1/N1.d2 (0.3.x) — the debuggability register** (2026-10-28,
      session 95, user directive): panic backtrace (symbol seat +
      fp-chain walk + one panic print law — the trap seats exist since
      session 83, the names and the walk do not) then DWARF v1 line
      tables = debugger integration (lldb by name and by line on a
      self-built child). N1.d1 LANDED 2026-10-28; N1.d2 LANDED
      2026-11-05 (session 125: the DEBUG:1 chain whole — the
      dst-snapshot remap, the driver threading, the writers'
      three-section CU family, and the lldb acceptance on the mac
      lane; the ELF roads' live seat rides the pending linux box).
      → [`docs/roadmap/phase-n-native.md`](docs/roadmap/phase-n-native.md)
- [x] **W.weak (0.3.x, additive)** — weak references land spec §1.1's
      own promise (wrc at offset 4, the Drop sentinel, the rc+wrc
      reclaim gate — lawed since 0.1.0, never surfaced): `weak[T]`,
      `weak.get()`, the runtime seats, the stdlib cycle-breakers that
      leak by construction today, the RC re-measure weak-aware.
      LANDED 2026-11-08 (sessions 106–133, whole): the language
      surface (weak/get/from/none, the payload law's diag pins),
      the runtime wrc seats on every road, the cycle fixtures
      (weak breaks what strong leaks, the heap-bump witness),
      get_weak + WeakVec + WeakMap, THE PEEKED-OPTION OWNERSHIP
      LAW (retain-on-Some, both roads), and the RC follow-on
      answered by construction (the wrc ops disjoint from the rc
      windows; the standing battery rows carry the weak-aware
      non-regression continuously).
      → the Phase W file
- [x] **W.paystamp (0.3.x, parity)** — the payload-stamp law:
      a consumer-side field read on a signature-crossed type is
      stamp-correct on boot, name-resolved on self (a
      site-declared same-named type steals the read — silent
      miscompile class, registered by the shadow-home law's
      fixture, session 133). `Ty.App` gained a declaring-path
      stamp seat written at the syms build; the decl-sensitive
      consumers consult it first (boot's resolution law).
      LANDED 2026-11-08 (session 134, whole: the mechanical seat,
      the stamp law — writer + both readers, the consumer audit
      closed by measurement, the offset-law rows).
      → the Phase W file
- [x] **W.ffi-native (0.4.0, RELEASE-BLOCKING)** — the native C-ABI
      lane riding W.register's `#[repr(C)]`: imports AND exports,
      static/dynamic linking, dlopen seats, callbacks, `extern "C"`,
      varargs, ownership/runtime rules, binding generation, and the
      capability interlock; the wasm road's W.R10 is not this.
      CLOSED WHOLE 2026-11-21 with D2 (session 181: the lane's
      registered surface whole through the sanitizer row; the
      amd64 twin's register harness — the G6 release cut's own
      leg — closed the standing callee-saved question with three
      latent defects healed in the same row).
      → the Phase W file + [`docs/design/interoperability.md`](docs/design/interoperability.md)
- [ ] **W.ulc (0.4.x)** — user-level concurrency, profile-first
      (threads' own §4 treatment: stack-switch seats, scheduler shape,
      the RC/fuel interaction table, decided docs-first).
      **Cut 2 LANDED 2026-12-01 (session 209)** — the cooperative
      switch seats probe-pinned: one arm64 body for mac and linux
      (the shared-PCS law), the amd64 SysV park (the resume rides
      the stack), four assembler-derived mn encoders,
      battery_ulc.rho's byte pins (4/4), and the seat probe's
      round-trip + cost legs (the emitted seat 7.1-9.5 ns/switch,
      the profile's call-class band; the amd64 container's
      roundtrip SKIPs on the qemu-user anon-exec wall, its
      byte-truth flew binding). Cut 3's first flight suspended
      honestly (the runner's one named refusal, the ABI laws
      recorded in phase-w-ulc.md for the resume; the session-210
      prep answered the resume's first question — the allocator's
      seed/grow ABI is in the phase file to the line and the
      far-band seat is RETIRED for the static x27-cells region +
      k.alloc'd context blocks, the band-seat decision rides
      there). **Cut 3 LANDED 2026-12-05 (session 217, the mac lane;
      the amd64/linux lane its registered remainder, landed the
      same day, session 218)** — the runner family whole on BOTH
      native roads: the five k.task_* kernels over the cut-2
      switch seat (mac: `backends/native/rt_arm64_mac_ulc.rho`,
      the x27 band; amd64: `rt_amd64_ulc.rho`, the SAME band
      offsets addressed absolutely at BSS_BASE 0x600000), the
      lower's task-anchor intercept on both roads (the other
      native roads refuse by name; wasm lowers the plain bodies),
      `std.task`'s raw surface, the six-fixture E2E family
      (spawn/join/yield, recycling, stale-join, join-once,
      live-tasks exhaustion, death-outside) byte-stable under
      `tools/ulc_e2e_fly.sh` (gate leg 2b's tail), battery_ulc's
      byte pins 9/9. **Cut 4 LANDED 2026-12-06 (session 220)** —
      the typed face whole on both native roads: `Task[T]` (the
      registered one-field struct over the handle word),
      `spawn_t[T](f: fn() -> T) -> Task[T]` + the FREE-generic
      `task_join_t[T](t: Task[T]) -> T` (the registered
      associated-generic face refuses on the rho road — the
      checker's associated pick fits its owner vars shallowly
      while the C mirror unifies deep), the result slot RAW BYTES
      lane-packed for the ret-seats' simple rows (wide rows refuse
      by name this cut — cut 5's hole), the panic task lane +
      DEAD-PANICKED + the typed join's named refusal on both
      roads, the switch publishing the incoming task's stack
      limit on both lanes (the yield's exhaustion + fuel checks
      read it; RHO_TASK_STACK/RHO_TASK_FUEL ride the init seat's
      env scans), the band +32 (ULC_LIMIT/STKSZ/FUEL/DEATHV;
      GCELL_BASE 37160), the E2E family six → eight → ten
      (`ulc_result` + `ulc_panic_join` landed with the code,
      `nest` + `ovf` completing the register's test list),
      battery_ulc 10/10. **Cut 5 LANDED 2026-12-06 (session 220,
      same day)** — the refusal matrix (the reach walk over the
      task body's AST at BOTH intercepts — typed closure + the raw
      fn_sym arg; the seat table classified from the code:
      Mutex.with, RwLock.read/write, Channel.send AND recv
      (send's bool answers CLOSED, a full ring parks),
      Atomic.wait; one stable named refusal; the alive-band law
      named — P8's post-lower body frees bound the walk's
      verifiable band), the RC table's differential counts (a
      switch releases NOTHING — exact 0, the static bl census;
      a typed death releases the frame: 3 release-class + 2 frees
      per cycle, the recycling witness flat across 2000 cycles;
      the register's RHO_CALL_PROFILE instrument recorded
      interp-only, the probe owns a static-census + self-symbolized
      sample instrument in tools/probe-ulcrc/), THREE heals the
      coverage sweep forced (the mint's captured-env lane — sxtw
      window-offset + 32-bit Ref store + phantom CallFn arg, the
      rc-139 SEGV dead; the mac env scan's ladder addressing a
      dead cell one nibble-class off; the scan's radix parse
      reading every value 0 — RHO_TASK_FUEL/STACK now provably
      engage, live proofs 5/5 byte-stable), and the coverage
      family (battery 15/15 — the typed road-gate twin + the
      lower's refusal lanes pinned with the firing-refusal-truth
      flips; the fly 15 fixtures + the env-judgment section; the
      wasm/interp backstop pinned both roads via wasmtime_leg's
      must-fail law; the tier-2 dlnx smoke grows the typed
      fixtures; lowcallsite carved per the law — the task-call
      lane's 736 lines verbatim into ir/lowtaskcall.rho).
      Registered holes: the amd64 ELF env seat, the amd64 exit
      teardown for slot-lane managed locals, the pre-existing
      amd64 env-family exec faults (native113/114) — next lanes.
      battery_ulc 15/15; Cuts 6-7 ride the ladder.
      **The ELF seats heal LANDED 2026-12-06 (session 221)** —
      cut 5's three registered holes closed, all one class: the
      death-tail fold's pooltop guard load (Load I32 from const 12)
      answered the CONSTANT BSS_BASE 0x600000 on both ELF isels
      (mac keeps its [x27+12] window cell; the ELF layout's own
      pool/bump boundary is the value the guard wants) —
      native113/114's rc 139 AND the t2_str "exit teardown" were
      the fold's FIRST folded death faulting on the unmapped cell
      (the RC-interaction reading retired); the amd64 env scan
      owns its caller scraps (the compare's al/r11b parks + the
      parse's cl digit ride full-64-bit tests — the scan zeroes
      eax/r11d/ecx once) — RHO_TASK_FUEL/STACK now provably
      engage on the ELF road (battery family total re-pinned
      3304 → 3312 measured), the fly lifts its skips: 15 amd64
      fixtures exec 5/5 (t2_fuel + t2_str live) + the amd64 env
      twin whole (the fuel trip, the STACK floor, the ovf pin —
      the fuel lever linux-wide); native113/114 green on both ELF
      roads under docker. The arm pushed isel_emit_arm64 past the
      law (2,022 post-fmt), so the whole Load arm (239 lines)
      carved verbatim into isel_load_arm64.rho (268; the walk
      delegates, 1,792) — byte-neutral proven: native113/114
      rebuilt on the carved module identical on all three roads,
      battery 15/15. NEW pre-existing find registered: the
      MAC env/args seat faults rc 139 on any non-empty walk
      (native113's RHO_FUEL row, native114 whole, garbage-pointer
      ldrsw; darwin artifacts byte-identical pristine-base) — a
      focused mac lane owns it, next lanes.
      **The MAC seat heal LANDED 2026-12-06 (session 221)** —
      the find was NEVER the env seat: it was the death-tail
      fold's darwin seam, two lowering holes (native106, no env
      use, was rc 139 at pristine HEAD too — any executed
      counted-buffer death faulted): the lane-0 raw deref (the
      fold's hdr arithmetic rides an I32-lane Sub dst the
      widening's Buf2 rule never flips — the isel's register-base
      lanes reached the deref RAW, the Load arm's own comment
      naming the seat without emitting it) healed by the
      sel_lane0_base_arm64 mirror in BOTH arms (below 2GiB the
      base rebuilds through x27, cbz-guarded for null, the seat's
      register untouched; the Store resolves the value first so
      the mirror dodges the const value's x17 claim — the first
      flight caught strb w17,[x17], x17 = 0); and the PHANTOM
      GUARD ([x27+12] is walker 1's stamp word on mac, the guard
      read 1, every non-null payload classed heap) healed by the
      MAC pooltop law — fns carrying a lane-0 memory seat answer
      Load(I32,I64(12),0) with the CONSTANT 0x7F000000 (the
      sretain/srelease leaves' own ceiling), the darwin twin of
      the ELF law. The gate buys byte-inertness for green fns;
      the registered residual: a green fn's guard still reads the
      walker stamp, so a literal-pool pointer's folded death
      there mis-releases — the ungated law + re-pins own it as a
      follow-up row. native159 (the seat E2E without the env
      family: the rc==1 arm, the store-back arm, the literal SKIP
      arm; interp and mac answer the same line) wired as gate leg
      2t; native113/114/106 green whole (the tier-1 rows + the
      4KiB edge). [The landing review's own finds, healed before
      the commit: leg 2t was registered in leg_desc/run_body but
      NOT in LEG_IDS/leg_tier/the sandbox wave — the claimed
      verification was unreachable; registered tier 1 and flown
      green; the phase file's byte-inertness sentence narrowed to
      the plane the mirror never touches (the store arm's
      value-first reorder moves bytes for value-materializing
      lane-1 stores — deliberate, documented at the seat).]
      **Cut 6 slice 1 LANDED 2026-12-06 (session 221, the review
      pass)** — Mailbox[T] + sleep_ns + the timer wheel whole on
      the mac arm64 road: the kernels (the 64-ring mailbox block
      with the wdst-table wake law — the design's +40 lane was
      the typed join's own pointer; the wheel doubling on the
      ninth arm, count rows both fields; sleep_ns + the idle law
      whole), the row-0 deadlock gate (main parked = the named
      panic; main merely yielded-out = the dispatch-to-main
      fallback), the tight-stack stand-down guarding the clock
      stub, THE QUEUE LAW (the yield re-enqueues before the head
      test — cut 3's order restored; the first flight's
      enqueue-after-pop made every sole-task yield read the queue
      drained and stole the run into a main↔child ping-pong whose
      stale-ctx resume was ovf's rc 139 — ovf has NO mailbox in
      sight), the mints' per-site T from the checker's own node
      stamp (the registry last-match scan was the dual-T sizing
      corruption), the band +2 cells (ULC_TIME 37160 / ULC_WHEEL
      37168, RESERVE 3184, GCELL_BASE 37176) re-pinned measured,
      the std face with the Mailbox.new() shape delta (the
      zero-arg free generic cannot bind T), all three plain
      bodies panicking by name, the road gate refusing the
      anchors on the ELF roads (slice 2's row), the walk's
      non-overreach pair (ulc_blk_mbchan: the mailbox body
      builds, the Channel.recv twin refuses). The fly 22 mac
      fixtures 5/5 + the env section (the fuel parity 1/2/3
      trips live, the stand-down gate's own RHO_TASK_STACK=1024
      mb_dead row) + the amd64 fifteen build-judged; battery_ulc
      18/18 (the band cells, the kernel texts, the dual-T block
      sizes with the counterfactual, the walk pair, the road
      gate); the panic catalog +3 rows both tables (panic_cov
      ok, self-test 20/20); native_dl carved per the law
      (driver/native_dl_s.rho, byte-neutral proven by the
      macho-dylib battery 10/10). Registered for slice 2: the
      amd64/arm64 ELF twins, the stale-cell wake lag residual,
      the 912-byte stub-risk window.
      **Cut 6 slice 2 LANDED 2026-12-06 (the same session)** — the
      amd64 SysV + arm64 ELF twins whole: the idle/mailbox/sleep/
      clock kernels on the amd64 road, the FULL absolute twin
      family on linux/arm64 (rt_arm64_ulc.rho — the window-plane
      receipt: the linux exec road has no x27 window, the mac
      kernels cannot serve it, the ADR far-pair law for the
      unaligned ELF CODE_OFF), the panic walk's band reads
      branched (mac byte-identical, the ELF roads absolute), the
      tag law (bit 0 on BOTH arm64 roads, bit 63 stays amd64's),
      the gates lifted to roads {3,1,2} (the wasm/interp refusals
      kept — the slice-3 fixtures' proof). THE FLY IS THREE ROADS:
      the vehicle 69 builds (23×3, sleep_main aboard), the lx exec
      legs through docker linux/arm64 5/5 each, the env sections
      on all three roads — 83 judgment rows green. THE CLOCK-FOLD
      FIND (the battery's needle law): the lx fold multiplied by
      997,902,848 (movk #15226 where 1e9's high half is 0x3B9A) —
      0.21% slow, the fixtures never crossed it, the fix landed,
      two stale battery pins healed measured. THE CORNER HEALED
      (the review follow-up): main's first anchor a real sleep
      with no spawn was a LIVE CRASHER (the wake dispatched slot
      0's never-written ctx cell, rc 139 at pc 0, live-proven) —
      the CUT-4 INIT SEAT hoisted into a shared stand-up helper on
      all three roads (guarded by [ULC_CUR]==0, called from the
      spawn's main branch + the sleep entry + the recv entry),
      ulc_sleep_main the fixture riding all three fly lists. THE
      RECV TWIN'S OWN CATCH (the standing fly's first lx leg):
      the recv entries took the hoist without the sleep's arg
      stash — main's recv read dead registers (mb_dead rc 139,
      live-proven) — fixed with the sleep's own stash shape, and
      THE FRAME LAW it taught: the stashes must sit below
      str_x30_pre's return slot (the first cut's 32-byte sub put
      the esz stash ON the x30 slot and the wake resume rets
      through it — the 48-byte sub keeps [sp+16..32] clear). THE
      BATTERY'S LANE LAW (registered): interpreted ELF fixture
      builds exceed the fuel/time budgets (the arm64 E2E build
      >300 CPU-s under the interp; wasmtime does it in ~2) — the
      ELF roads' fixture-level proofs live in the fly, the battery
      pins the kernels at the extractor level (the amd64 family
      row 5696 + the arm64-ELF rows, the svc/imul-1e9/1064
      needles, the typed +40 slot words). battery 20/20; suite
      767/767; selftest 2792/0; threads 15/15; spec_cov ok;
      panic_cov 20/20; every file under the law. Registered:
      (b) the panic-without-kernels ELF fault (no runner band →
      rt.panic's absolute read faults rc 139 — the class is old,
      the address now honest; a kcalls-image band carve parked);
      (c) the battery lane law; (d) slice 1's pair rides on.
      → [`docs/roadmap/phase-w-ulc.md`](docs/roadmap/phase-w-ulc.md)
- [ ] **W.0.5 (windows)** — PE/COFF writer + Win64 ABI isel +
      DLL-import kernel tails + CreateProcess on the dispatch table's
      reserved row; cross-produced, wasmtime-minted first child.
      → [`docs/roadmap/phase-w-0-5-windows.md`](docs/roadmap/phase-w-0-5-windows.md)
- [ ] **W.0.4.0 (0.4.0)** — the closing window's decision group and
      seven waves (registered 2026-11-10, session 142): the landing
      rule amended (both compilers whole — boot stays the user's
      `rho`), the **Map[K, V]** reorder (spec §30's examples and std
      have contradicted each other since §30 landed; one migration
      commit, no compat layer), the **main protocol** (the u8/Result
      holes are lawed: `()`, `i32`, or `Result[(), E: Error]`), the
      **symbol-space register + the never-list** (`spec/syntax.md` §9
      — every token sequence owned, registered, reserved-0.5, or
      never; the syntax closes once, here), and the **mission line**
      (production-usable: a first-line wasm language, native
      binaries for real tools — the two acceptance tables are the
      release gate's last legs). Then: **A** the front-end window
      (where/bounds/supertraits, if-let/while-let/let-else, for-head
      patterns, init shorthand, `..=`, type alias, short closures,
      Debug), **B** the error model (From/Error, the Option/Result
      methods, main), **C** the breaking cleanup (the Map migration,
      the Iterator old-form zeroing), **D** the register's tail (dyn
      + the named-argument seat; the native C lane), **E** the
      native close (the native91 remainder, threads + Mutex/RwLock/
      Channel, the pin recast), **F** the user surface (std.text,
      buffered io, collections, for-over-containers, the CLI
      contract, the LSP seats), **G** the evidence line (the bench
      table, the determinism claim, the published panic catalog, the
      two-compiler method note, onboarding, the release cut).
      **W.0.4.0g** makes 0.4.0 the final planned source-breaking
      window and registers the compatible-evolution contract;
      **W.0.4.0h** owns the value/view/mut/Hash-key decisions that
      cannot be changed compatibly later. A row lands whole or moves
      whole ONLY if it is deferrable; a release-blocking row delays
      or narrows the release claim instead.
      The window's content LANDED whole: every wave A–G
      content-wise, D2 whole, the decision group executed
      (W.0.4.0a–h, each accepted change landed with its
      migration in the same commit); the closing cell —
      the tail-zero checklist's final pass + the v0.4.0
      tag — rides G6's release cut (unfrozen 2026-12-03:
      the 42h interpreted ring was killed after 19h silent
      before `native: rewrites`; G6's ring now rides
      `W.runner`'s `wasmtime` fast path instead of the C
      interpreter).
      → [`docs/roadmap/phase-w-0-4-register.md`](docs/roadmap/phase-w-0-4-register.md)
- [x] **W.R19 — the surface-law batch** (lawed in spec 2026-11-23, code
      pending; the spec is the source of truth, this row is the
      landing order). Every item below must land on **both**
      compilers (boot C + self rho) and, where it is visible to
      `fmt`, in **both** printers — the two-consumer law
      (`spec/formatting.md` §9). **THE BATCH LANDS WHOLE
      2026-11-29 (session 205 close-out)** — A (defects), B1–B7
      (B3/B5/B7 session 203; B6 cut 1 boot + cut 2 self, 89fac5a9),
      C1/C2, D1/D2, and E's std sweep (cuts 1–2: the if-let
      adoption and the compound-assign migration with its mask
      law) are all landed; the batch's last cells were B6 cut 2
      and the target-spell arity law's generalization to every
      trait (ee3e1da9), both verified by the day's flights (suite
      734/734, selftest 2726/0, batteries whole, diffself floor
      81/81, tier-0 gate green). The tree-wide censuses (the
      3,411/708 while-for ratio, the 3,761 accumulations, the
      3,948 explicit Option matches) stay as the syntax backlog's
      standing input — adoption continues opportunistically, the
      batch itself is whole. **The while→for adoption's
      clear-shape exhaustion, measured 2026-11-30 (session 206b)**:
      the converter's own patterns census 180 element-walk matches
      across 70 files — and the converter converts 10, refusing
      170: the matches are overwhelmingly bodies that USE their
      index (the nested two-level walks over blocks/insts and
      params/bounds — parallel-index shapes the for-in form cannot
      carry by the converter's own law), so the clear-shape class
      is exhausted at ~10 sites in 8 files (link.rho, build.rho,
      exprty.rho, impls.rho, syms.rho, driver/lib.rho, fmt/lib.rho,
      zz_static_probe.rho; loop_audit green, the fmt fixpoint
      holds, the batteries fly whole). The 3,411-while census
      stands as P4's retired row's standing input, no longer an
      adoption queue. THE EXHAUSTION'S OWN GATE CATCH (same day):
      modernize_loops' leg-tb live grip row pinned link.rho's
      "10 canonical -e shapes" — the batch emptied that supply, a
      dry sweep of every libs/compiler file answers 0, and the row
      went red on its own landed truth; the flip keeps the
      live-text substrate but grafts one canonical walk into the
      live copy and demands the count at EXACTLY 1, so a future
      live shape the census missed answers 2 and names itself.
      **A · defects, no decision needed:** A1 `..=` on a `for` head
      prints `..` in both printers and silently drops the final
      iteration (`boot/include/ast.h:258` and
      `libs/compiler/parse/pexpr_model.rho:161` carry `closed`;
      `boot/src/fmt.c:1051-1053` and
      `libs/compiler/fmt/lib.rho:1120-1124` print unconditional
      `..`). **A1 lands as one red-pinned slice:**
      (a) both printers preserve and re-parse the exact for-head
      form, with direct output goldens in `boot/src/fmttest.c` and
      `libs/compiler/battery_selfrun_floor.rho` — fb alone is boot-
      only and cannot accept the self half;
      (b) `range_closed_test.rho` loses its cancelling return
      oracle: print and golden `s=10`, `len(t)=3`, `len(u)=3` and
      `hit=0`, then return 0 explicitly (`// exit: 0` plus the
      `// out:` rows), so fb sees the rewrite while the ordinary
      suite independently pins the intended values;
      (c) `range_empty_test.rho` adds the held-out
      `for k in 0..=0` row with `// out: k=1`, and its header stops
      saying that the row rides a future landing;
      (d) using D1's hardened marker contract below, the two runnable
      fixtures carry top-level, site-specific markers
      `// fmt-preserves: for i in 0..=4`,
      `// fmt-preserves: for i in 5..=4`, and
      `// fmt-preserves: for k in 0..=0`. A bare
      `// fmt-preserves: ..=` is FORBIDDEN here: ordinary comments
      already contain that text and would satisfy the literal
      search after every executable closed form was lost;
      (e) red-before evidence applies the repaired fixtures and
      goldens without the printer fixes: each printer's direct
      golden fails, the restored closed-single behavior diverges,
      and every site marker is independently lost. Green-after
      evidence runs targeted STRICT over the two runnable range
      fixtures, the equivalent behavior comparison on SELF-formatted
      copies, both printer batteries, and `RHO_GATE_ONLY=fb`;
      A2 the self printer drops an impl's `where`; A3 `use a.b.{…}`
      refuses beyond the first segment though `syntax.md` §4.4
      admits any prefix; A4 plain `use a.*` parses and binds nothing
      silently; A5 `use m as x` does not bind the alias;
      A6 a native build **writes its artifact without the execute
      bit** (mode 0644 — `tools/native_smoke.sh:105` chmods it by
      hand; `build` should set the mode and, on darwin, sign). Its
      landing removes that manual chmod and adds a regression that
      executes a freshly built artifact directly, plus darwin
      signature verification;
      A7 a native build **depends on the working directory**: it
      writes `build/selfcli.txt` relative to CWD and refuses anywhere
      without a `build/` (measured: `cannot write
      '/private/tmp/one/build/selfcli.txt'`) — a native build must
      work in a plain project directory. Its regression starts in a
      fresh empty directory outside the checkout, builds with an
      explicit output path and NO pre-created `build/`, then executes
      the artifact;
      A8 duplicate imports that bind the same name to the same target
      are a collision, and the 42 tracked files carrying one migrate
      in the same landing (`module-system.md` §2);
      A9 a closed slice bound is desugared to `hi + 1usize` and
      wraps at the target's maximum `usize`, returning an empty
      slice instead of the §20-required `slice out of bounds`
      (measured: `a[0..=4294967295usize]` prints `len=0` and exits
      0 on wasm32; **re-measured 2026-11-25, session 193: the
      amd64 ELF road answers the same len=0/exit 0 — the wrapped
      hi+1 rides a 32-bit len lane there too**). A9 owes a
      regression that asserts exit 101 and
      stderr on both compilers, including `a[0..=m]` and `a[..=m]`;
      it must not reuse a self-cancelling return-value oracle;
      A10 the signed MIN edges lack their required lowering guards:
      `MIN / -1` can emit a raw `i32.div_s` / `i64.div_s`, so the
      defined `MIN` wrap (spec §4) escapes as the engine's `integer
      overflow` trap. The measured WASM/native matrix (staged mirror
      + direct builds, 2026-11-24): **i32** — boot interpreter wraps,
      boot wasm wraps (guarded), self native mac-arm64 wraps, self
      wasm TRAPS; **i64** — boot interpreter wraps, self native
      mac-arm64 wraps, boot wasm TRAPS, self wasm TRAPS — so the i64
      guard is missing in BOTH compilers' wasm emission and the i32
      guard only in self's. The zero-divisor law is a SEPARATE cell:
      `/0` and `%0` panic, and A11 owns self wasm's runtime zero
      guards. `MIN % -1 = 0` needs no WASM overflow arm, but it still
      needs the zero-divisor guard; moreover AMD64's shared `idiv`
      can trap on the quotient overflow even when the consumer wants
      only the remainder. **Boot's root cause is found to the line**:
      `emit_divmod` names its parameter `bool i64`, which SHADOWS
      `rho.h`'s `typedef int64_t i64`, so both `-1` consts
      (`boot/src/emit.c:450,455`) silently parse as `(i64_var - 1)` —
      arithmetic, not a cast. The i32 lane survives by coincidence
      (`(0 - 1)` is all-ones and the writer's `(i32)` truncation lands
      `-1`); the i64 lane's const becomes 0, so the guard re-checks
      `rhs == 0` and its wrap arm multiplies by 0. Disassembly-verified
      (`csel x28, xzr, x8, eq`; the fresh compile is byte-identical);
      `-Wall -Wextra` stay clean on it (shadow needs `-Wshadow`). The
      other two shadowing locals (`bin_wop`, `emit_divmod_uns`) never
      cast `(i64)` — unaffected; the tree-wide sweep found no other
      shadowed typedef cast, and the class now has its instrument:
      `tools/c_shadow_lint.py` (+ `c_shadow_lint_test.sh`, 4/4) walks
      every boot function body for typedef-shadowed locals/params and
      flags the `(name)` uses where the cast silently became an
      expression. The sweep's verdict is that A10 is the class's ONLY
      live instance, and the gate leg rides the heal commit (the lint
      is red until the locals rename; no red leg rides the release
      tree). **Self native AMD64 is explicitly IN SCOPE**: the
      measured matrix above does not cover it, and
      `libs/compiler/backends/native/iselh_f32.rho`'s
      `emit_amd64_divrem` has only the zero check before its shared
      signed `idiv`. **The owed AMD64 measurement LANDED 2026-11-25
      (session 193, the F5 delegation + docker)**: i64 `MIN / -1`
      TRAPS (SIGFPE, rc 136), i64 `MIN % -1` TRAPS (rc 136 — the
      shared idiv raises on the quotient overflow even though the
      defined answer is 0), and i32 `MIN / -1` WRAPS (q=-2147483648,
      rc 0 — the i32 lane already answers the defined wrap on
      amd64). The fix still owes the overflow arm at
      `emit_amd64_divrem` (DivS and RemS); mac-arm64's wrapping ISA
      is not acceptance evidence for
      this seat. Self's fold pass already defers both signed MIN
      edges to runtime (`passes_fold.rho:107-134`). The heals (rename the three
      shadowing locals or cast `int64_t` explicitly, plus the AMD64
      overflow arm) and NON-FOLDING `divmin32/64` + `modmin32/64`
      fixture rows ride the next libs/ window together. Acceptance
      executes those rows on every backend, including self native
      AMD64 — no red row rides the release tree;
      A11 the self compiler's WASM backend has NO runtime
      division/remainder guard at all: `backends/wasm/irgen_base.rho`'s
      `BinKind.DivS/RemS/DivU/RemU` seats emit the raw wasm
      opcodes, so a runtime zero divisor escapes as the engine's
      `integer divide by zero` trap instead of the defined
      `division by zero` panic (spec §4), and A10's `MIN / -1`
      arm is missing on DivS. The comptime fold carries the zero law
      for CONSTANT divisors (`passes_fold.rho:407-417` rewrites a
      const-zero divisor into `Term.Trap("division by zero")`) and
      defers both signed MIN edges (`passes_fold.rho:107-134`), which
      is why corpus 082's constant `/0` passes on the self road — it
      folds. Measured 2026-11-24 with a heap-loaded divisor through
      the staged mirror: boot interpreter panics, boot wasm panics,
      self NATIVE mac-arm64 panics (the native backend's own guard,
      with the N1.d1 backtrace), self wasm traps. The heal is one
      guarded lowering in the wasm backend's four div/rem seats
      (eqz-check → the defined panic; the `MIN / -1` arm on DivS),
      modeled on the native backend's own guard. Its fixture matrix
      is NON-FOLDING and covers runtime `/0` AND `%0` for signed and
      unsigned i32/i64, so all four seats and both widths fail before
      the heal and pass after it; A10 owns the separate divmin/modmin
      rows. Existing 082 remains the constant-`/0` anchor, not proof
      of runtime or `%0` coverage. The fixtures ride the same libs/
      window — no red row rides the release tree. panic_cov's first
      flight (2026-11-25) adds the message-parity cell: boot's
      UNSIGNED remainder guard names the panic `remainder by zero`
      (emit_divmod_uns's own ternary) while the signed seats, the
      comptime fold, and the self native road all say `division by
      zero` — the unification plus the cross-road `%0` message rows
      ride this landing (`lang/rem_zero_test.rho` pins the boot
      side meanwhile; the catalogs carry the split truthfully).
      **B · lawed, needs AST or checker work:** B1 completes the
      printer's **authored-form** policy — `if let`, `while let`,
      `let else`, `T?`, closed slices and closed match ranges (no
      `match` rewrite, no `__rng<N>`, no `+ 1usize`). A1 owns the
      early for-head closed-bit fix; B1 keeps that row green and adds
      direct BOTH-printer goldens + behavior pins for every form in
      `spec/formatting.md` §8. B2 postfix `T?` replaces prefix `?T`,
      including parenthesized composite types, and `ptr` becomes
      reserved. B1/B2 land ATOMICALLY so every emitted `T?` re-parses.
      The same landing migrates live prefix-type uses and `ptr`
      identifiers, refreshes printer goldens/diagnostics, retains
      explicit old-prefix and reserved-identifier refusal rows, and
      adds repeated-suffix + parenthesized-composite regressions on
      both compilers/printers. B3 the label sigil `'outer:` with
      `break [label] [expr]` and `loop` as an expression; the same
      landing migrates live unsigiled labels and labelled
      break/continue, refreshes golden/diagnostic text while keeping
      explicit old-form ambiguity/refusal rows, and adds value/unit
      loop-expression regressions on both compilers;
      B4 record update `S { ..old, x: 1 }`;
      B5 `derive Clone` (deep slotwise `clone()` calls) and `derive
      Default` (struct targets with zero-safe fields only);
      B6 generic `Drop` targets; B7 the orphan law and whole-program
      duplicate-impl coherence (`module-system.md` §8).
      **C · lawed, needs the position seams:** C1 indexes, slice
      bounds and the named count seats accept any integer type with
      a checked conversion (negative or above the target's maximum
      `usize` → `index out of range`), with the panic catalog and
      old `usize`-only/negative-count fixtures migrated in the same
      landing. Until then both panic catalogs retain the current
      `make count negative` row and mark `index out of range` as
      pending; C1 also reruns A9's maximum-closed-bound regression
      after the conversion seam changes; C2
      `--set mod.sub.NAME=value` for any module's top-level const,
      compile-time only, unknown path exits 2.
      **D · measurement and guard debt:** D1 a behavior-preservation
      gate leg (`run(f)` vs `run(fmt(f))`, stdout+exit) plus precise
      authored-surface pins; D2 a direct printer comparison over
      leg 2e's set. *D1's behavior instrument landed 2026-11-24
      (cut 1 of the W.R20 window, tools-only):
      `tools/fmt_behavior.sh` + gate leg fb, tier 1 at registration
      and tier 0 NOW. Registration was 307/307 across
      corpus/lang/print/eq/params/std; the review flight is 308/308,
      zero divergences, 14s. `leg_fb` scopes FMT_BEHAVIOR_STRICT=1
      through `sh -c`; census remains the direct tool's non-STRICT
      form. The census PROVED A1 (`for i in 0..=4` formats to
      `0..4`, five iterations becoming four) and exposed
      range_closed's exit-masked oracle (original and formatted
      copies BOTH return 0); A1's contract above owns that repair.
      The SURFACE contract is a column-0
      `// fmt-preserves: <literal>` declaration whose literal must
      survive outside marker lines. The 2026-11-24 review found four
      acceptance blockers: (a) an indented marker could satisfy its
      own check; (b) the syntax-blind literal search let ordinary
      comments satisfy a bare operator; (c) a missing explicit path
      or zero runnable files produced a GREEN 0/0 result, even when
      inherited into `RHO_GATE_ONLY=fb`; (d) shared preserve files
      and copy names raced, and targeted copies could leak on
      interruption. **D1's hardening landed 2026-11-24**: formatted
      marker lines are excluded after optional leading whitespace;
      missing explicit paths and empty/no-runnable selections fail;
      the full gate clears the direct-tool FMT_BEHAVIOR_FILES
      override; each run owns a checked `mktemp -d` and unique same-
      directory copy names, with exact-copy cleanup on every exit;
      and the literal contract requires code-shaped, site-unique
      payloads rather than pretending the search is syntax-aware.
      `tools/fmt_behavior_test.sh` rides fb and holds 15/15 rows:
      preserved/lost payloads in census + STRICT, indented self-match,
      ordinary-comment false friends, missing files, empty/refusal-
      only selections, format refusal, concurrent instances including
      one shared fixture, signal cleanup, and workdir/copy leaks.
      `leg_fb` runs that battery BEFORE the full suite; even an
      inherited nonexistent FMT_BEHAVIOR_FILES path now leaves the
      gate's full 308-file set intact. COVERAGE BOUNDARY: fb runs
      boot's `./build/rho`; legs 2e/D2
      cover compiler/std, not these range fixtures. Self therefore
      needs A1's direct golden/re-parse rows and the self-formatted
      behavior comparison — a green fb is never the whole two-
      consumer proof. REPRODUCIBLE BASELINE: the three test sources
      containing `..=` are `tests/lang/range_closed_test.rho`,
      `tests/lang/range_empty_test.rho`, and
      `tests/diag/range_unsigned_test.rho`. STRICT over exactly
      those paths reports **2/2 preserved, 1 refusal-skipped**, not
      three runnable rows; no fixture carries a marker yet, so this
      is behavior-only evidence, not surface-branch validation.)
      D2's instrument landed beside it
      (2026-11-24): `tools/fmt_compare.sh` — the direct
      boot-vs-self byte comparison over leg 2e's own 178-file
      set, the self side batched. Census at registration:
      **177/178 identical; the one disagreement is A2 itself** —
      the self printer drops the impl `where` clauses in
      std/collections/lib.rho (3 sites). A1 is outside this
      manifest (the range fixtures are not in leg 2e's set); even
      on a set that included them, both unfixed printers would
      AGREE on the wrong bytes. D1's behavior + site-specific
      surface pins and A1's direct SELF goldens own that defect;
      D2 owns cross-printer agreement on its registered set. The
      strict form (FMT_COMPARE_STRICT=1) joins the gate when A2
      lands, enforcing the two-consumer law cell by cell.*
      **E · adoption owed:** std and libs use the surface forms the
      language already has. The evidence: `if let` appears **3**
      times in the tree against **3,948** explicit `Option` matches,
      and that is downstream of B1 — a form the printer rewrites is
      a form nobody writes. The sweep lands after B1, and it is the
      std-driven input the syntax backlog grows from (the 3,801
      `x = x + …` accumulations — re-counted 2026-11-25, up from
      3,767 at registration: the accrual continues, new code pays
      the same debt; the compound-assign forms already see 55 uses,
      adoption at 1.4% — and the span-returning `std.text` API are
      the next two). **Cut 1 landed 2026-11-28 (session 201, std
      first)**: std/collections' four clear single-arm Option
      matches migrate onto the if-let form (Map.has's wildcard, the
      get_or fall-through, the two empty-None walks) — the sweep's
      rule is the clear shape only: the peeked-weak rows keep their
      named binders (the peeked-Option ownership law), the two-arm
      bodies with side effects keep their matches. The census's
      tree-wide counts stay the backlog's input; std leads.
      **Cut 2 landed 2026-11-29 (session 204, the compound-assign
      std sweep)**: std's exact-shape accumulations migrate onto
      the compound forms — 202 local `x = x + e` and 20 field
      `self.f = self.f + e` sites across 13 packages (the
      line-start exact-LHS==RHS-left shape; the three shifted-copy
      spellings `x[i] = y[i + k]` are not accumulations and stay).
      THE SWEEP'S OWN FIND — THE MASK LAW: `i = i + 1 & cap - 1`
      parses `(i + 1) & (cap - 1)` (+ binds before &), but the
      compound form folds the WHOLE right side into its operand —
      `i += 1 & cap - 1` reads `i += (1 & (cap - 1))` and EATS the
      probe-wrap mask; the suite caught it as three red fixtures
      (collections_test's 100-put table answering index out of
      bounds through the unbounded probe). The four wrap sites
      (rehash's walk + put/get/remove's probe steps) hold the
      long form with the law pinned at the seat ("this line never
      migrates"); the sweep discipline records it: a mechanical
      compound-assign rewrite refuses any RHS carrying an operator
      weaker than +. The audit that surfaced the cut also caught
      the init-shorthand drift class std had been sitting in since
      the A-wave (leg 4's tier-B drift list never watched std/ —
      the printer printed the shorthand while five std files kept
      the long literals, invisible to every leg): the five files
      heal to their fixpoint and std/*/lib.rho joins tier B's
      byte-audit list. Verified: the suite 728/728, the fmt
      fixpoint over all 16 std files (the batch verb's own
      --check walk), leg 4 green with tier B at 329 files.
      **The adoption continues 2026-11-29 (session 206, the
      compiler tree)**: libs/compiler's own sources ride the same
      exact-shape sweep — 3,882 compound forms across 148 files
      (the fresh census 2026-12-01, session 208: the long-form
      exact-shape count stands at 550 tree-wide against 3,985
      compound forms — the sweeps took ~3,250 and the remainder is
      the converter-refusable shapes plus the mask-law holds)
      (locals, fields, index slots; no RHS carries an operator
      weaker than +, and every audited call-bearing RHS is a pure
      read), the boot-fmt fixpoint holds over the whole moved set
      (the batch verb's `--check` walk over the tree answers only
      the designed tier-A classes), and the suite 735/735 +
      selftest 2726/0 + the diffself floor re-fly green on the
      moved tree, and the while→for converter's tail matcher
      takes both spellings now (the tier-0 flight's own catch:
      the live-grip row found zero long-form increments left to
      convert). The accretion back-stop: the census re-counts
      stay the backlog's input.
      **Cut 3 landed 2026-11-29 (session 206, the if-let adoption,
      tree-wide)**: the clear-shape census counts 865 two-arm
      `Option.Some(B) => { BODY }, _ => {}` matches across
      libs/compiler and std, and the migration moves 864 of them
      onto `if let` (the one hold is std/collections' weak-peek
      row — cut 1's own named exclusion, the peeked-Option
      ownership law's binder keeps its match). The tool's own
      find, healed before any landing: a nested clear-shape match
      (an outer site's body carrying an inner one) made the
      bottom-up order eat the lines between the two blocks — the
      outer span went stale the moment the inner replacement
      shrank its interior; the landed loop applies OUTERMOST
      spans only per pass and re-detects on the rewritten body
      until the census answers zero (the corrupted first draft
      never left the working tree — the whole-tree compile
      caught the parse cascade at fmt/lib.rho and the tree
      reverted clean). The renderings heal through the formatter's
      own pass — which exposed THE LANDING'S OWN FIND, a latent
      boot-parser defect the 864 new authored if-lets turned
      tree-wide: the `if let` desugar minted its synthesized match
      with `p_new` AFTER the body parsed, so the node's span was the
      NEXT statement's first token (lines past its own body), and
      the formatter's comment drain keys on the statement's start
      line — every fmt round replayed the comments under that line
      ahead of the if-let, walking each block up one statement per
      pass (the 2-pass fixpoint law broken; lowval.rho's
      five-comment run oscillating past cap_lookup/consts). Fixed at
      both compilers' desugars (boot/src/parse.c rides the `if`
      token's span off the discarded ND_IF shell; self's
      parse/pexpr.rho m.span = n.span), after which the adoption's
      raw output IS its own fixpoint byte-for-byte — the 29 files an
      earlier unfixed `fmt -w` had touched came back to the HEAD
      comment placements (a HEAD-anchored audit: 18 displaced
      blocks, each restored above its original anchor statement, the
      re-audit answering 0). The tier-0 gate's own flight caught the
      arc's last stale pin — panic_cov's nonliteral-allowlist anchor
      at lower.rho:645, a line the adoption's shrink moved to 636
      (the generic trap re-mint's site, its reason unchanged) —
      re-pinned in the same landing. The whole-tree compile answers
      clean, and the verification battery re-flies (fmtbatch 231
      green, the canary re-mint byte-identical twice against its
      pin, selftest 2726/0, the tier-1 suite 568/568, tests/ 735/735
      byte-identical to out.txt, diffself's floor, GATE GREEN tier 0
      28/51 + 23 skipped wall 246s).
      Remaining order:
      B1/B2 (the printer's
      surface-form policy — B2 LANDED 2026-11-27, session 199, one
      atomic landing: the postfix grammar is law-implementing
      (spec/syntax.md §3's grammar byte-for-byte — the ? binds the
      primary, so `[]T?` is a slice of optionals and `([]T)?` the
      optional slice via the NEW `'(' type ')'` primary whose
      grouping the annotation chases unwrap in place, the suffix
      repeats, and the retired prefix `?T` refuses by name); `ptr`
      became a reserved word at both compilers' central identifier
      seat (the `ptr[T]` constructor keeps its grammar — the
      reservation is the identifier), and the landing migrated the
      live `ptr` identifiers (15 files: the self compiler's ir/
      driver/ backends seats and the suite's extern/repr fixtures —
      the code-context sweep, `ptr[` type spellings restored) plus
      the last embedded prefix uses (emtest's `-> ?i32` rows); the
      sugar seats (boot's opt_q/TY_PAREN, self's Ty.AppQ/Ty.Paren)
      render authored in both printers and unwrap at the chase —
      the semantic world never sees them; the serializers encode
      the spelled-out forms; the two-latent-seat finds on the way
      (varty's variant-ctor instance read, exprty's make element)
      normalize through the chase; fmt/tydecl.rho split out of
      fmt/lib.rho at the type-renderer seam (the 2,000-line law);
      the golden rows: fmttest.c's qmark_postfix_authored and the
      floor battery's twin, the fixture qmark_sugar_test.rho (both
      runners judge it 1/1, fb's STRICT census holds), the refusal
      fixtures qmark_prefix_test.rho and ptr_reserved_test.rho) — B1's statement-form slice LANDED
      2026-11-27, session 199: `if let`/`while let`/`let else`
      print authored in both printers (the syn_if_let /
      syn_while_let seats + the let_else arm bit; the desugared
      form stays the checker's and emitter's input), both printers
      hold the fixpoint over the authored text, direct goldens
      landed in `fmttest.c` (let_sugar_authored_forms) and
      `battery_selfrun_floor.rho`, the marker-bearing fixture
      `tests/lang/let_sugar_test.rho` judges under both runners
      and fb's STRICT census, and the landing healed the let-head
      grammar's own gap — a qualified variant head
      (`let Option.Some(v) = … else`) parsed in neither compiler's
      let detection though the match arms' grammar always accepted
      it; the closed match-range row landed the same night — the arm
      carries the authored bounds (`rng_lo`/`rng_hi`/`rng_pure` on
      both compilers' ArmNode), the binder and the desugar's guard
      print nowhere, a pure range arm prints no `if`, an authored
      `if` rides in the AND's right arm; the `T?` row landed with
      B2's postfix arc — B1's cells are whole) → A5 (the imports batch's last defect cell; LANDED
      2026-11-28 as cut 1, session 200, whole: the measured truth
      is that the registered alias-bind symptom was already healed
      for value paths (the F2 qualified-resolver row) and the real
      cell was the TYPE position — §3's `app := path ['['] types
      [']']` never fired past the dot and the resolvers never
      consulted the import map, so `collections.Vec[i32]` and the
      alias form `cc.Vec[i32]` were unreachable. Both compilers
      now mint the dotted path as one App name when arguments
      follow (the bare T.Item projection keeps its arity-free
      grammar), resolve it through the scope's module bindings
      (the leaf = a PUB type item of the bound module — the
      loaded items map), and honor the paystamp order (the
      annotation STAMP answers first, the name ladder only on the
      miss — the self's audit arms never consulted it). The
      remaining cell is the associated-call form (`mod.Type.ctor`,
      `V.default()` through an item alias) plus the item-alias
      inference lag — the call lanes' type-head resolution rides
      cut 2 → A8 LANDED 2026-11-28 (session 200, whole: both binders refuse duplicate-import and import-vs-own-declaration collisions through one seat each — boot's bind_import over all nine puts, the self's twin over all eight, Binding carrying the dotted source the diagnostic names; the migration swept 43 duplicate-line files, 297 pub-use-shadowed plain lines out of nine facades, the wasm/prelude_text dead bindings out of six more, and facade_selfuse's star-vs-explicit pair migrated with its pin 53→74; fixtures use_dup_identical/targets/alias/own_item_test.rho judged under both runners + boot's use_dup_collision white-box + the portmap row; selftest 2610/0, suite 697/697, zero same-name multi-binds on the re-scan; the master-wave's own binder variants and their two text-pinning fixtures were superseded at the 2026-11-28 session-201 reconciliation — the stricter binder rules, the master-side parse superset stays (the pub-use brace refusal is the A3 arm's landing, both parsers) →
      C1 (LANDED 2026-11-28, session 200, whole: any integer width
      indexes, slices, and counts with a checked conversion to the
      target's usize — the check side's 0.3.0-tightening refusals
      re-opened on both compilers, the emit side's conversion guards
      added (a negative signed, or a 64-lane value past the target's
      usize, answers `index out of range` ahead of the bounds
      compare — the make count negative spelling retired, its row
      folded into the catalog's index out of range, the panic_cov
      allowlists synced); the comptime fold's folded-negative-count
      hole closed by the value-based guard (a `0 - 1` count types
      usize under the literal adaptation and handed back a 4 GiB
      slice — boot answering an ENGINE memory fault); and the
      widened seats EXPOSED a real elision-correctness defect — the
      W.R5 guard-proof marking was name-keyed and a shadowing
      match-arm payload binder inherited the counter's proof — fixed
      by the identity-keyed marking (GuardPair carries the counter's
      resolved Local) with the while-seat marking moved post-check;
      the canary re-pinned; three 0.3.0-tightening fixtures migrated
      to positive pins + index_signed/index_wide landed; the A9
      max-bound regression re-run green under the conversion seam
      (index_wide_test)); cut 2 LANDED 2026-11-28 (session 200):
      the associated-call form through a module binding —
      mod.Type.ctor(args) / mod.Type.method(args) — both compilers
      (the dotted chain parses as method(field(path, mod), member),
      the lanes flatten the receiver chain, the owner resolves
      through the module bindings, boot's assoc body factored into
      ck_assoc_call shared by both lanes, the self's checker AND
      lower flatten identically; cc.Vec.default() pinned under both
      runners) — the row's registered seats CLOSED the same day
      (session 200): the local-package associated call + the
      qualified GENERIC free-fn call's field reads failed for ONE
      root (the substitution rebuilt the substituted Apps WITHOUT
      the decl stamp — the paystamp law's own answer: the stamp
      carries the decl; ck_subst_ty's App arm now carries the
      original's decl pointer on the rebuilt instance; the
      fixture's third half pins qtype.Holder.new(8) +
      qtype.mk(4)'s field reads, out: 8/4) — A5's registered
      surface is WHOLE → C2 (LANDED 2026-11-28, session 200, whole: `--set
      mod.NAME=value` reaches any module's top-level const — boot's
      apply_set dotted branch (the leaf resolves a const of the
      bound module's syms; the unknown path keeps exit 2) + the
      konst-slot fix that made mod.NAME READS reachable surface at
      all; the self's set loop moved before the const fixpoint
      (check_graph_seeded — the fold's put-if-absent keeps the
      override; the old loop applied post-fold and the bodies never
      saw it) + the qualified const read folds (the comptime PATH
      arm was single-segment; module-path reads rode the runtime
      emission of the decl's literal); set_module_test.rho judges
      1/1 under both runners) → B4 (LANDED 2026-11-28, session 200, whole: the record update
      `S { ..old, x: 1 }` / `S { ..old }` — both compilers,
      parse/check/emit-lower/fmt; the base evaluates exactly once
      and must be the literal's own struct type (boot stamps the
      literal's minted App with its decl for the identity check);
      the unlisted fields copy from the base with managed fields
      retained (a field read yields +1); the listed ones replace;
      the enum-row lane refuses at check (the copy's retain walks
      by tag — the later cut's machinery); the emit's TWO
      representation worlds (the W.R3 frame temps for all-scalar
      let-locals vs the heap ref) branch the copies, the record
      update's own let never marks, the self's structs are heap
      objects (the fields in the block, never row vregs), the
      self's Node carries the base as the empty-fname sentinel,
      and the kernel's retain consumes-and-yields (the parked slot
      takes the retain's result); the fmt prints the authored
      `..base` first, the fixpoint holds; record_update_test.rho
      judges 1/1 under both runners) → B6. **B3 LANDED WHOLE 2026-11-29 (session 203)** — the
      label sigil `'outer:`, `break ['label] [expr]`, `continue
      ['label]`, and `loop` as an expression whose type is its
      break values' type — both compilers, both printers, three
      cuts: boot's lexer/parse/check/emit/fmt (1bc6d55), the self's
      twin across lex/parse/check/low/fmt/dump with the
      block-argument IR's exit-param value seat (d394884), and the
      migration — the unsigiled forms refuse by name, the bare
      IDENT after break reads as the carried value, six fixtures +
      four batteries' embedded sources migrate, and the flip caught
      boot fmt's second for-label seat printing text that no longer
      re-parsed (dfcf6d9). Two latent defects healed with the
      check's loop stack: a break outside any loop and a labeled
      break through a closure boundary both fell through emit as
      silent no-ops under the old flat label set. Tier-0 gate GREEN
      on the whole tree at 253s. **B5 LANDED WHOLE 2026-11-29
      (session 203)** — derive Clone and derive Default on both
      compilers (c842237): the §25 mint law's next two traits, the
      Debug lane's own shape (gates + body mints + the
      ordinary-code check); Clone and Default target structs in
      this cut (an enum's tag dispatch and its zero hand-write);
      Default pre-gates every slot zero-safe and the mint builds
      the zero per type; Clone's slot law rides the minted body's
      own check. The landing healed a real parity defect the twin
      caught: the self's zero-safe law read narrower than boot's
      (no Option, no zero-safe-enum recursion, no array recursion)
      — the widened law lands in check/zerosafe.rho, one text on
      both roads. **B7 LANDED WHOLE 2026-11-29 (session 203)** —
      the orphan law and whole-program duplicate-impl coherence
      (b7f5549): a trait impl lives in its trait's package or its
      target type's package (the field-privacy law's own
      pkg_dir + tree containment), one (trait, type) pair has
      exactly one impl program-wide (the second errors at its own
      declaration), and the landing healed a real boot/self
      placement divergence — the self carried target-home for
      every non-Show/Debug trait where boot had none; §8 settles
      one text: the orphan law governs all impls and the SEALED
      set (Eq/Ord/Hash/Drop/Clone/Default) keeps the stricter
      target-home rule. **B6 LANDED WHOLE 2026-11-29 (sessions
      203/205): cut 1 (boot, 361081c8)** — the generic target
      spell compiles, the recorded instance's walker seats the
      instantiated method, and two laws closed the probe's holes
      (the target-arity law: the bracketed target's list must
      match the struct's gparams; the fully-determined-instance
      law: an unconstrained literal parameter refuses by name,
      the enclosing fn's OWN parameters riding). **Cut 2 (the
      self road)** — the target-arity law lands in
      check/lib.rho's impl seat BEFORE the home law (boot's text
      byte-for-byte; the old spelling refused through the
      instance-arity audit text instead), and the SAME SESSION
      generalized the law to EVERY trait (both roads: the probe's
      `impl[T] Eq for Wrap[T]` on a non-generic struct was boot's
      silent-accept-at-check / dead-callee-at-emit hole — the
      machinery cannot engage, so the spell refuses at the
      declaration now, boot's check2.c common path +
      checktest's b6-target-arity-eq row + tests/diag/
      impl_target_arity_test.rho on floor.txt; derives are
      exempt — the derive grammar carries no parameter list, and
      a generic target under a derive stays the derive lane's
      own named refusal, the diag fixture that caught the first
      cut's ordering), the
      fully-determined-instance law lands in exprty's literal
      arm (the open position reads as the enclosing fn's own
      gparam when cur_gps carries the name — the abstract body
      instantiates at the call, the wash is boot's; the law's
      refusal is boot's text), and the DEATH-PATH WIRING was
      verified whole (the d2 mint at the literal + the generic
      hook firing at scope death, alive/drop byte-identical
      under both runners — tests/lang/generic_drop_test.rho, the
      drop-order twin). The landing healed FOUR latent reds the
      tier-1 batteries carried since 2b's tier move (no full
      battery flight since session 198): the self checker's
      closure boundary never reset the loop stack (break 'a
      inside a closure resolved against the enclosing loop —
      boot's ck_fn_body law; the heal saves/resets/restores in
      exprty's Closure arm, inst_family's instantiation road its
      twin; tests/diag/closure_loop_stack_test.rho pins it and
      joins floor.txt, diffself 1/1), the derive byte-law gate
      read Clone/Default into the Debug law (a slice-slot
      derive Clone refused 'the byte law cannot derive' where
      boot's mint answers ''[]i32' has no methods' — Clone
      carries no pre-gate, Default's zero law gated above), and
      three stale pins healed (the B3 label-refusal rewording
      and the W.R6 row's unsigiled embedded source, the B7
      duplicate-impl text, the sealed-home row's unsatisfiable
      expectation — check_src's single-module world cannot carry
      a foreign home, the shape seal fires first on both roads),
      plus battery_ckcache's gate row grew past the default 2^32
      (the // fuel: 2^36 header, the bench convention). Verified:
      suite 732/732, battery_stmt 50/50, battery_front 59/59,
      battery_ckcache 18/18, diffself floor 79/79 + the new row,
      fmt fixpoints whole. D1/D2's
      instruments and D1's hardening are landed. Landed
      2026-11-26/27: A1 (16ba5fa — owns D1's fixture adoption),
      A10 (851a9e8; the arm's signed-only scope + the stale div
      pins repaired bb33ce8 — the tier-0 gate's first free-machine
      flight caught both), A11 (80bf269 — owns W.R21's message
      unification), A2 (the impl arm's where clauses + the
      printer's own type walker, the authored `()` everywhere;
      owns D2's STRICT gate wiring — the whole-set census joined
      the gate under FMT_COMPARE_STRICT=1 and answers 179/179),
      A6+A7 (the user seat's artifact carries 0755 + the darwin
      signature, the toolchain home derives from the executable —
      never the CWD — the source rides absolute, the smoke's leg
      5 owns the regression), A9 (the closed bound's checked
      successor in both compilers' lowering, the authored `..=`
      in both printers — the +1 desugar never rode the AST; the
      max-bound fixtures pin exit 101 on the interp, boot-wasm,
      and self-wasm roads).
      → the law: `spec/syntax.md` §3/§4.4/§5/§6.2,
      `spec/type-system.md` §17/§20/§24–§26/§28.2,
      `spec/module-system.md` §2/§8, `spec/spec.md` §1.1/§3/§6,
      `spec/formatting.md` §8/§9
- [x] **W.runner (0.4.x)** — execution runner separation: keep the C
      interpreter (`boot/src/interp*.c`) correctness-only, run tests
      and heavy self-compiler workloads on `wasmtime` now, and leave a
      clean switch to `native` once the native backend stabilizes
      (registered 2026-12-03 after a 42h interpreted `native_ring`
      leg-2 run stalled 19h silent before `native: rewrites` and froze
      four sessions). Four small cuts:
      (1) **Remove the global `build/selfcli.txt` lock + add progress
      logs**: `libs/compiler/zz_selfcli.rho` reads `RHO_SELFCLI_REQ`
      (falling back to `build/selfcli.txt`) so concurrent callers use
      independent request files without blocking on `build/selfcli.lock`;
      `libs/compiler/driver/native_dl.rho` logs progress through
      `ck.ginsts`, `rewrites`, and `isel` (also diagnose the 19h stall
      before `native: rewrites`).
      (2) **Swappable self-compiler runner (`wasmtime` default)**:
      `build/rho-self` and `boot/src/driver.c`'s `--target` native lane
      route through `RHO_SELF_RUNNER=wasmtime|native|interp` (default
      `wasmtime` over a cached `build/selfcli.wasm`, rebuilt only when
      sources change; `interp` kept as explicit fallback).
      (3) **Ring & smoke fast path**: `tools/native_ring.sh` and
      `tools/ring.sh` leg 2 run `mirror.wasm` under `wasmtime` (~8 min
      vs 42h+ interpreted; legs 3–4 still exercise the built native /
      child binary directly); `native_smoke*.sh` rides the fast
      `rho-self`.
      (4) **Test runner fast path (`wasmtime` default, `native`-ready)**:
      route `gate.sh` leg `2b` (batteries) and language test execution
      through `wasmtime` by default behind a swappable runner knob
      (`wasmtime | native | interp`), keeping C interp only for
      `--selftest` and interpreter-specific pins (instruction-exact
      `// fuel:`, deterministic fake clock/rand).
      **Cuts 1+2 LANDED 2026-12-03 (session 214)** — the request
      channel moved off the shared file: `zz_selfcli.rho` reads
      `RHO_SELFCLI_REQ` (empty-or-absent falls back to
      `build/selfcli.txt`) via `std.process.getenv`, and
      `tools/selfcli_run.sh` is now the ONE runner law — the
      `build/rho-self` shim delegates to it and boot's
      `delegate_native` shells the same law, so the C side writes
      no request and holds no `selfcli.lock` anymore. The three
      roads behind `RHO_SELF_RUNNER=wasmtime|native|interp`
      (default `wasmtime`): the wasmtime road runs the cached
      `build/selfcli.wasm` (the wrapper's own `find -newer`
      staleness law, a per-pid temp + rename mint so concurrent
      first callers cannot corrupt the cache; `make
      build/selfcli.wasm` is the explicit form) with an independent
      per-invocation request file named by the env row — the WASI
      road preopens `/` (`io_open` rides fd 3, the first preopen;
      wasmtime resolves guest-relative paths from `/`; leading-slash
      paths never open) and normalizes every caller path — relative
      or absolute, any caller cwd — to its `/`-relative form, the
      artifact deriving from the same normalized path so the write
      lands at the true host place; the native road rides the
      parked `build/ring/zz_selfcli.darwin-arm64` with the env row
      in its real environment (the mac-arm64 env seat) and paths
      host-native; the interp road keeps the historical
      shared-file + lock channel byte-for-byte (the deterministic
      environ shim answers empty, which is WHY the shared file
      stays that road's only channel). Unknown runner values and a
      missing wasmtime refuse by name. The `native_dl.rho` progress
      seat: the ginsts walk — the phase the killed 42h ring sat
      19h silent in (the registry grows under the walk, so the
      per-module lower lines stop and nothing speaks until
      `native: rewrites`) — logs its head line and per-500
      progress; the diagnosis recorded: not a wedge, the
      interpreted lower+ginsts phase simply costs more than any
      patient cap (wasmtime answers the same phase in minutes).
      Instruments: `tools/selfcli_runner_test.sh` (6 rows, riding
      gate leg tw beside the trio) and the collision battery's
      build rows re-pinned to `RHO_SELF_RUNNER=interp` (the lock's
      laws guard the fallback's shared file; the wasmtime road's
      no-lock half is the runner battery's rows 2 and 6). Verified:
      both batteries green (6/6, 4/4), fmt fixpoints byte-clean on
      both edited `libs/` files, selftest 2726/0, gate leg 2d green
      through the new default road.
      (3) **Ring & smoke fast path LANDED 2026-12-04**: ring.sh and
      native_ring.sh ride the runner law through rho-self —
      wasmtime the default, `RHO_SELF_RUNNER=interp` restoring the
      audited interpreted road (the `RHO_RING2_FUEL` rows riding
      there), ring.sh's work dir moved in-tree (`build/ring`, the
      WASI road's one-preopen law), the grandchild/child legs
      keeping their direct-execution and shared-channel laws.
      MEASURED HONEST WALLS (session 215's probes, and the
      correction they force): the whole-tree WASM self-compile
      answers in wall minutes at the 2026-10-25 tree (~2 min,
      re-flown byte-clean today) and in ~25-35 min at the 0.4.0
      tree (177 modules, the closure +67% since 10-25 — check
      ~2 min, the lower ~6s/module with the big modules
      (ir/model 643 fns, ir/lay 675) dominating, isel+emit
      minutes; the native road's progress lines name every
      module). The `native_ring.sh` comment's "~5 min at the
      2026-12-03 landing" was the 10-26-era number carried
      unmeasured — the landing's verified legs were gate legs,
      not the whole-tree wall — and re-points at these numbers.
      The compile stays RC/kernel bound end to end (the perfmap
      samples put ~55% in the five kernel twins; the profile
      unchanged since the fast era) — the growth is the tree's
      own size, and the registered performance levers (module
      parallelism, the warm incremental cache, the RC classes)
      own the wall from here. THE FLIGHT LESSONS THAT LANDED AS
      LAWS: a bare alarm+exec outer guard kills only the sh and
      ORPHANS the leg's runner (the G6 record's 2026-11-23 class,
      reproduced — 17 and 40 CPU-minute orphans walked out of
      this session's first flights); the legs now ride
      `tools/cap.sh`'s group-kill watchdog through the explicit
      `RHO_CAP_MAX` milestone knob (1..14400, a bad value refuses
      by name; the 60s dev law stays the default), and
      `cap_test.sh` grew rows 6-8 (8/8). The measure-on-a-quiet-
      host law is real: the memory-bandwidth-bound compile
      inflated ~10x under a host daemon's contention before the
      probes separated the two.
      (4) **Test runner fast path LANDED 2026-12-04**: `rho test`
      executes under `RHO_TEST_RUNNER=wasmtime|interp` (wasmtime
      the default) — the compiled case runs as one external
      wasmtime invocation judged by the same stdout/exit laws (a
      defined panic rides home as exit 101), the interp pins route
      back per case (`// fuel:` pins, `RHO_FUEL`, concurrent +
      heap probes, the host-pin source needles, block-form
      fixtures, the deterministic-shim import family), the forked
      lane leads its own process group so the overrun kill takes
      the wasmtime grandchild, and the knob validates at the
      verb's head (unknown refuses by name, exit 2, before any
      case runs). `native` slots in when the native backend
      stabilizes — the knob's law refuses unknown values by name,
      so the third seat lands without a second migration.
      Instruments: `tools/testrunner_knob_test.sh` at 15 rows —
      EVERY `case_wants_interp` pin class now carries a battery
      row (the default road, the interp fallback, the head
      refusal, host-guard, shim argv/environ, fuel, concurrent,
      heap, clock, block-form, the OOM needle, the
      host-absolute-path needle, entropy, concurrent-wasi, the
      `RHO_FUEL` lever) riding gate leg tw beside the cap battery
      and the runner battery (10 rows). Verified: suite 762/762
      under the default, selftest 2730/0, knob 15/15, cap 8/8,
      diffself floor 81/81, cli_golden byte-identical, gate legs
      1/tw/14 green.
- [x] **W.monoclone (0.4.x)** — the monomorphizer's clone-drop class
      (registered 2026-12-03, session 213, docs-first off the
      measured probes — the A10 precedent): boot's `clone_subst`
      (`check2_mono.c`) deep-clones a generic fn's body per
      instantiation, and the audit walked every case against
      ast.h's union and then probed each candidate shape under
      boot. **Three user-visible drops, measured 2026-12-03**:
      (1) `u.agg.base` (`ND_STRUCT_LIT` case, lines 266-283) — a
      record update inside a generic fn body reaches the instance
      as a PLAIN literal: `upd[K](k: K, base: S) -> S { S { ..base,
      n: 7 } }` called with `f=42` answers `s2.f=0` silently
      (param-base and let-base shapes alike), and a managed
      unlisted field trips the plain-literal completeness refusal
      ("field 'name' must be initialized") — the base gone before
      emit sees it; the SAME shape in a non-generic fn answers 42
      on both emit branches (the paren probe forces the
      `!base_slotted` road and it copies). (2) `u.range.closed`
      (`ND_SLICE` case) — a closed slice inside a generic fn body
      loses its final element: `s[1..=3]` over 0,10,20,30,40
      answers the open `s[1..3]` (r=30, want 40; the direct
      non-generic form answers 40) — A9's seat, the +1 rides the
      emit reading the bit the clone never copied. (3) the
      node-level `pmut` flag — `let (mut a, b) = p; a = a + b;`
      inside a generic fn body REFUSES ("assignment to 'a'
      requires a mut binding") — the binder's mut-ness lost at the
      clone, a lawful program falsely rejected. **The degradation
      cell**: `n->is_become` is also uncopied — `become` in a
      generic body degrades to a plain return (same values, the
      tail-call guarantee silently gone); measure at the landing.
      **The perf cell**: `n->no_alloc` (the W.R3 frame-slot mark)
      is uncopied — clones heap-allocate where frame temps would
      do; behavior-equivalent, measured at the landing with the
      bench line. **The hygiene sweep** (printer-only bits the
      clone drops; mono bodies never print, benign today, copied
      in the same commit so no future seat can hang on them):
      LoopNode.sigil/syn_while_let, ForNode.sigil/pat/closed, the
      ArmNode let_else/rng_lo/rng_hi/rng_pure seats (the
      range-arm and let-else and for-pattern desugars all run
      BEFORE the clone — probed: closed for-head answers 5, the
      match range arm answers low/mid/hi, the let-else answers 7/-1,
      the for-head struct pattern answers 330 — so these drops
      never fired; `no_bcheck` re-derives through the post-check
      marking, probed for-over-slice answers 20). The heal is one
      boot commit: the three semantic copies (base deep-cloned,
      closed copied, the node flags pmut/no_bcheck/is_become/
      no_alloc copied) plus the hygiene copies, with the probes'
      fixtures judged under both runners (red-before: each probe
      answers wrong under today's boot) and the canaries re-pinned
      where the emission moves. The self-road question rides the
      same window: inst_family carries no AST clone of its own, so
      the self likely substitutes at walk time and holds none of
      this class — run the probe matrix on the self road before
      pinning to record the answer. The switch's coverage census
      answers clean: the only NodeKind outside clone_subst is
      ND_TYPE_SEAT (a trait-decl pin seat, never in a body) and
      the default case is loud.
      **THE HEAL LANDS 2026-12-04 (session 214, one commit as
      contracted)** — boot's `clone_subst` carries everything the
      audit named: the node flags (`pmut`/`no_bcheck`/`is_become`/
      `no_alloc`) copy beside `pub`/`end_line`; `ND_SLICE` copies
      `u.range.closed`; `ND_STRUCT_LIT`/`ND_VARIANT` deep-clone
      `u.agg.base`; the hygiene sweep copies
      `LoopNode.sigil`/`syn_while_let`,
      `ForNode.sigil`/`pat`(deep)/`closed`, `MatchNode.syn_if_let`,
      and the `ArmNode` `let_else`/`rng_lo`(deep)/`rng_hi`(deep)/
      `rng_pure` seats. Fixtures: `101_generic_record_update`
      (f=42 n=7 / g=42 n=7 — red f=0 n=7),
      `102_generic_record_update_managed` (kept 7 4 — red: the
      completeness refusal), `103_generic_slice_closed` (r=60 c=60
      — red: index out of bounds at w[2]),
      `104_generic_mut_destructure` (r=3 — red: the false mut
      refusal), `105_generic_become_self` (r=6, the green-twin
      regression guard; T rides as a passthrough — an abstract T
      takes no operators at the generic check, which the first
      staged draft violated and the fixture now says),
      `tests/diag/generic_become_cross_test.rho` (the emit's
      named refusal fires on the cloned instance — red: silent
      degradation, the 5,000,000-depth stack exhaustion).
      **The self-road question answered by measurement, and the
      row's assumption corrected**: self's mono DOES keep an AST
      clone — `check/clone.rho`'s `clone_mono_node` (a flat
      field-copy over the self Node's ~80 fields) — and it
      dropped MORE than boot: `closed` (103 PANICKED on self:
      index out of bounds where boot's red was r=30 — the same
      lost bit, louder failure), `is_become`, `no_bcheck`,
      `borrow_init`, the printer seats
      (`let_else`/`if_let`/`while_let`/`rng_pure`/`short_closure`),
      the deep seats `rng_lo`/`rng_hi`/`fpat`, and the decl-only
      vectors (`wheres`/`supers`/`trait_segs`) — all copied in
      the same commit (one heal, one commit, both compilers: the
      class name is the contract). The self matrix re-measured
      post-heal: 101 `f=42 n=7 / g=42 n=7`, 102 `kept 7 4`,
      103 `r=60 c=60` (was the panic), 104 `r=3`, 105 `r=6`, the
      5,000,000-depth self-recursive wall answers
      `12500002500000` (=sum(1..5M), constant stack — the flag
      rides), and the cross shape refuses by name with boot's
      text (the instance-named diag `lower …aof$i32: 'become'
      across functions …`). Suite 758/758, selftest 2726/0 — the
      hunt that surfaced on the way: the testrun interp-pin
      scanner's first draft took `ALEN` on a static needle table
      and SIGSEGV'd every external-lane case (ALEN reads the
      APUSH header a static table does not carry; sizeof math is
      the fix, the crash reports named the frame) — healed in
      the same window; cli_golden 37 rows byte-identical; fmt
      fixpoints byte-clean on both edited `libs/` files.
- [x] **W.recupdenum (0.4.x)** — the self check never refuses the
      record update's enum-typed field (registered 2026-12-03,
      session 213, docs-first off the measured probes; the B4
      lane's follow-up). Boot's record-update seat refuses an
      enum-typed field by name, listed and unlisted
      (`check_expr.c:1553-1561` and the unlisted walk below it —
      "the record update's enum-typed field '%s' rides a later cut
      (the copy's retain walks by tag)"); the self's seat
      (`check/exprty.rho:1107-1172`) has no enum law at all — the
      tree's only "by tag" mention is the lower's own comment
      (`ir/lowval.rho:1123`) CLAIMING the check refuses, and the
      else branch it guards would `Load(Ref, off)` the enum's tag
      slot and `k.retain` it (a small integer dereferenced as a
      pointer — the corruption class, never reached on boot
      because boot refuses first). Measured 2026-12-03 under
      boot: both spellings refuse with the named text; the
      struct-typed field control passes whole (`5 1` — the law
      does not over-fire on struct Apps). The self road's
      behavioral answer is now unblocked (ring killed 2026-12-03). The heal:
      the twin refusal in exprty's listed walk (after the
      visibility check, before the initializer walk, on the
      SUBSTITUTED field type — boot substitutes before its TY_APP
      test) plus the unlisted walk (the self has no walk over the
      decl's unlisted fields today — a new loop skipping the
      listed names), boot's text byte-for-byte; diag fixtures for
      both spellings judged under both runners, red-before on
      self until the twin lands (the fixtures ride the heal's own
      commit). The generic-indirection question rides the same
      window's measurement: boot's test reads the substituted
      type, so a Var position survives the abstract body —
      whether the INSTANTIATED call re-refuses decides whether
      the mono body re-checks the seat (measure before pinning).
      Acceptance: the probes' fixtures green on both roads,
      red-before evidence recorded, the suite byte-green, the
      canaries re-pinned where the emission moves them.
      **THE HEAL LANDS 2026-12-04 (session 214)** — exprty's
      listed walk carries the enum law (after the visibility
      check, before the initializer walk, on the SUBSTITUTED
      probe — `ty_gparamize` + `ty_gsub` + `proj_resolve`, the
      instance's concrete type) and the unlisted walk exists (a
      new loop over the decl's fields skipping the listed names,
      the same probe, boot's text byte-for-byte); both are
      update-gated on `has_base` — plain literals keep their
      enum fields. Red-before measured on self 2026-12-04: all
      three shapes compiled clean where boot refused by name —
      the listed shape answered `n=7` rc=0, the unlisted `n=7`,
      and the managed-payload shape answered `add ` (the payload
      SILENTLY DROPPED while the base's own match printed
      `base add kept` — the row's corruption class made
      user-visible). Green-after: all three refuse rc=1 with
      boot's exact text; the plain-literal control compiles and
      runs both roads (`add 4` — no over-fire); the
      generic-indirection cell measured 2026-12-04: boot refuses
      the abstract body (12:10, the update seat's own fire) and
      self refuses at the instantiation — `check: the
      instantiation of 'upd[Op]': the record update's enum-typed
      field 'e' rides a later cut (the copy's retain walks by
      tag)` — the mono body re-checks the seat, the Var position
      survives the abstract body on self exactly as the row
      asked. Fixtures: `tests/diag/recupd_enum_{listed,unlisted,
      managed}_test.rho` (3/3; the suite is 758 files now);
      suite 758/758 in 10s under the wasmtime default; selftest
      2726/0; cli_golden 37 rows byte-identical; fmt fixpoint
      byte-clean on the edited file.
- [x] **W.R20 — the gate's own runtime** (registered 2026-11-24; can
      land before W.R19, it changes no language semantics). Measured:
      gate #4 is **39m38s**, of which the self printer's leg alone is
      ~10 min because it pays a **1.56 s process floor per file** over
      ~400 file-or-rounds; nine legs (2i–2q) each rebuild the same
      `libs/compiler/zz_selfcli.rho`; legs run strictly in sequence.
      Five changes: (a) build that module once and reuse it; (b) one
      driver process per leg instead of one per file; (c) legs run
      concurrently under their own caps; (d) `RHO_GATE_TIER` ∈ {0,1,2}
      with **tier 0 the default** and under ten minutes — tier 0 is the
      everyday set in `tools/gate.sh`: build, `--selftest`, `rho test
      tests`, the white-box blocks, formatting and behavior checks, the
      native build/validate halves, CLI/LSP/editor/static guards, and
      two benches. Exact leg IDs and tiers are read through
      `RHO_GATE_LIST=1 ./tools/gate.sh`, never mirrored here;
      tier 1 adds wasm-validate and the wasmtime corpus + host native
      smokes; tier 2 adds the docker cross-matrix, the dylib/sanitizer
      legs and the ring; (e) the source-hash check cache reuses
      unchanged work. A skipped leg prints `SKIP (tier N)` and the
      reason, and the final report carries the aggregate skipped
      count (cut 2). The bench budgets and the row set live in
      [`docs/roadmap/phase-perf.md`](docs/roadmap/phase-perf.md) §2/§5.
      **Legs by target**: [`docs/targets.md`](docs/targets.md) owns each
      target's required build/validate/execute cells; `tools/gate.sh`
      owns the executable leg IDs and tier registry. This row owns the
      execution mechanisms and the rename, not a second copy of either
      registry.
      **The rename**: `native-*` → the canonical target identifiers
      in `spec/spec.md` §7's closed table, with **no aliases** and no
      inferred `<os>/<arch>` template; a **28-file** sweep of `tools/`
      plus the CLI's refusal text lands atomically. *LANDED
      2026-11-27 (session 199, one atomic commit): the closed table
      gained its two missing rows first — the D2-LNX shared-object
      roads were real and gated but never registered
      (`linux/arm64-dylib`, `linux/amd64-dylib`) — plus the
      artifact-rendering rule (the identifier's slash renders as a
      hyphen: `<stem>.darwin-arm64`, `.linux-arm64`, `.linux-amd64`;
      the dylib and `.so` roads keep their extensions). The grammar
      is now the table whole: boot's `--target=` and the self
      request's TARGET row accept the canonical spellings only — the
      retired `native-*` spellings, the bare `wasm` alias, and
      `aarch64`-style arch tokens refuse by name and list the set
      (the clitest rows pin a retired spelling and an arch token
      refusing; the golden battery's refusal row is byte-pinned).
      The sweep: 24 tools scripts, the gate's sandbox target loops
      + the suffix map, both compilers' target parsers and
      refusal/diagnostic texts (the atomics refusals on both roads
      renamed together — parity), the pkg manifest's native-row
      refusal, the artifacts' suffixes, the five fixtures'
      operational comments, and the operational docs; the status-log
      archives and the roadmap's landed records keep the retired
      spellings verbatim (history, not operations). The bench_line
      rustc spelling (`wasm32-wasip1`) is rustc's own namespace and
      stays. Verified: selftest 2574/0 (the pkg pins healed in the
      same landing), the suite 688/688, cli_golden 15 rows
      byte-identical, battery_front 59/59 (render_target now renders
      `arch/os` canonically), gate legs 2i/4 green — the sandbox
      wave flying the canonical TARGET rows E2E through the rebuilt
      self module.*
      *Cut 1 landed 2026-11-24 (the tools side alone — the ring
      flight's no-libs law held the CLI surfaces): the gate
      restructured around a leg registry — `RHO_GATE_TIER` ∈ {0,1,2},
      default 0, a skipped leg prints SKIP + the honest reason (the
      tier, or not-selected under the `RHO_GATE_ONLY` iteration
      affordance; `RHO_GATE_LIST=1` mirrors the plan); leg ids went
      unique (the second 2j/2k/2m became 2jc/2kl/2mx); the nine
      sandbox legs share ONE self-module build and run in waves of
      four (exec oracles tier 1, docker twins tier 2, per
      targets.md §3–§5; measured 97s under a resident ring flight —
      the two monster fixtures are the whole cost, the seven small
      fixtures ~1s each); leg 2e BATCHED — one interpreter process
      per 45-file chunk, four lanes, `driver.fmt_file` holding the
      whole fixpoint law in-process (178/178 green in 44s; the old
      per-file double process paid a measured 2.1s floor ~12.5 min);
      the budget pair landed as leg b0 (`tools/bench_gate.sh` +
      `bench_gate_baseline.txt` beside it: nbody 29.2ms → 45, json
      58.5ms → 90, recorded under ring load — conservative
      ceilings); leg 1 carries THE RING GUARD (a live ring flight
      refuses the rebuild — the session-186 law structural,
      proven live on its first day); (e) verified already true
      (`make clean` preserves build/ck, the interpreted legs ride
      it warm — the 2.1s floor is parse+link, not check). Owed on
      the row: the first free-machine tier-0 wall measurement
      (post-park full gate — the ten-minute budget is the row's
      acceptance), leg 4's boot-side batch verb, and THE RENAME
      (needs the CLI refusal text in both compilers — post-park).
      *Cut 5 landed 2026-11-29 (session 204): leg 4's boot-side
      batch verb — the row's last owed cell. `rho --fmtbatch
      [--check] <list-file>` (the --selftest class: a tool face
      answered before the verb dispatch, the help names it, the
      goldens re-pin) walks a list at ONE process for N files with
      the per-file verdict unchanged — the single-file verb's law
      factored into fmt_core, one body both consumers judge
      through; `--check` IS the old tier-B cmp (the file sits at
      its fixpoint byte-for-byte). The walk is counted and printed
      whole (`fmtbatch: walked N`) and leg 4's false-green law
      reads THE VERB's own count now, demanded from every lane; an
      EMPTY list refuses (the 0/0 class closed at the verb). The
      diag seat that made it honest: fmt's per-file registry reset
      split into diag_forget_files (registry only) — a batched
      verb resets BETWEEN files and never kills the capture its
      caller reads. Measured: 210 ms → 16 ms on the same 100-file
      walk (13.3x), the leg answers ~1s wall (the battery + both
      tiers); instruments: tools/fmtbatch_test.sh (12 rows, riding
      leg 4 before the walk) + clitest's fmtbatch_verb (the usage
      laws, the walked count, the mode difference, the failure
      naming). selftest 2723/0, the suite 728/728, cli_golden 37
      rows byte-identical, legs 4/14/fb green.*
      **THE ROW LANDS WHOLE 2026-11-29 (session 205 close-out)** —
      the registered contract's five changes (build-once, batch
      per leg, tiered execution, leg concurrency, incremental
      reuse verified true) are all landed with their cuts above,
      the fmtbatch verb was the last owed cell (session 204), and
      the one wall-clock contract holds by the same ledger: the
      post-fmtbatch tier-0 flight answers 242s against the
      under-ten-minutes band (the PERF table's row records it).
      *Cut 3 landed 2026-11-25 (tools-only, mid-flight, session
      192): 2d's request-channel fanout — the 46 re-host rows ride
      `runner.test_paths` in at most four in-process chunks
      (tools/selfcli_batch.sh: the capped monster rows fly as
      single-file chunks so the wave's wall is the monster itself;
      a chunk's cap is the SUM of its members' per-row caps), one
      interpreter per chunk instead of one request per test — the
      measured wall **6:32.69 → 3:40.28** under the resident ring
      flight, every row green through the batch; the request
      channel keeps its one honest row (the differential run pair
      still goes through the wrapper, so wrapper + lock +
      selfcli.txt stay under test). The channel-free driver
      (libs/compiler/zz_gate_rehost.rho) is written and removed
      around the leg, gitignored beside zz_gate_fmt.rho, invisible
      to a running self-compile (the entry's use-graph, not the
      directory). The machinery carries its own battery
      (tools/selfcli_batch_test.sh, 12 rows — the chunk law, the
      cap sum, a green fly, a red fly naming the wedge, the
      collection refusals, cleanup idempotence) riding leg 2d
      before the batch (the fb law). Leg 4's ~1000-file fmt walk
      lanes four ways (the same lists, the same verdicts) and
      carries THE FALSE-GREEN CATCH: the walk is counted and
      demanded back whole, so a splitter/walker naming drift — the
      class the landing's own first flight caught (an awk prefix
      dot; the leg answered GREEN in 0s) — answers RED; proven by
      two injected reds (a broken fmt path names the files; the
      drift names every never-flew lane).*
      *Cut 4 landed 2026-11-25 (tools-only, session 192): THE
      UNFLOWED-LEG CATCH — the aggregate counter counts from the
      registry, so leg pc (W.R21's own tier-0 leg) had flown
      NOWHERE while the plan said RUN (found while registering eo:
      `RHO_GATE_ONLY=pc` printed no leg row and still answered
      "1/47 green"). The flight sequence names pc and the new eo
      now; an executed-leg ledger (sequential bodies and green
      group waits both record) is checked against the registry at
      the gate's end and an unskipped leg without a flight is RED —
      proven on an unwired copy (`GATE FAIL: leg(s) pc counted
      green but never flew`). eo rides
      `tools/exit_oracle_lint.py` + a 10-row battery: every
      runner-judged fixture must carry a judged pin (`// out:`,
      `// err:`, an explicit `// exit:`, `// expect:`, a test
      block, the concurrent family) — the unpinned default-exit-0
      shape is W.R19 A1's cancelling-return class, silent on
      failure and blind to balanced wrong answers; ten fixtures
      repaired to printed + gilded values (alias, closure_short,
      forpat, if_tail_discard, iflet, init_short, supertrait now
      print their counts; pin_confirm, trait_lane, vec_default
      gained the pins their prints never had; vec_default's stale
      2026-10-27 STATUS block now tells the repaid truth),
      range_closed rides its A1 exemption, the lint answers
      **649 judged + 1 exempt**, and the exempt self-heals when
      the file gains pins.*
      *Cut 2 landed 2026-11-24 (tools-only, mid-flight): the
      aggregate skipped-leg count — the final report and the
      `RHO_GATE_LIST=1` plan print `legs: R/T green, S skipped
      (tier 1: x, tier 2: y, not selected: z)`, counted straight
      from the registry (no runtime counting, so the parallel
      group's subshells cannot lose a count), every bucket mirroring
      `skip_reason`'s own semantics so the line always agrees with
      the printed per-leg SKIP rows. Verified mechanically against
      the RUN/SKIP column on all four plan shapes: tier 0
      (23/45 green, 17+5), tier 1 (40/45, the five tier-2 legs),
      tier 2 (45/45), and an `RHO_GATE_ONLY` selection (2/45, all
      43 "not selected").*
      **The one wall-clock contract**: acceptance uses one COMPLETE
      tier-0 run including leg 1's rebuild and leg 2b, with the host
      and concurrent workload recorded. The 97s sandbox-only number
      and the 176s run under a resident ring flight without leg 1 or
      2b are diagnostics, not that baseline; adding a separate ~90s
      rebuild estimate does not turn them into a measured full run.
      **Measured 2026-11-27 (session 198, the fourth flight of the
      night — the first three each caught and healed one latent red:
      the survivor class, the irgen_load fmt drift, the port map's
      two missing rows)**: **GATE GREEN (tier 0), 985s** (16m25s),
      27/49 legs green + 22 SKIPped (17 tier-1, 5 tier-2), host
      darwin/arm64 with no rho-side concurrent workload (leg 1's
      rebuild and leg 2b whole) — with the session-close correction
      that the host was NOT fully idle: two 12-day CPU-spinning
      smoke leftovers (native42.mac-arm64 in /tmp/e2c4, ~2 cores
      since Nov 15, found and killed at the session's end) rode
      through both green flights, and the user's own processes
      carried 3-4 cores besides — the 985-1018s band carries that
      load, and a truly idle host answers faster, CONFIRMED the same night by the sixth flight on
      the final tree (the I5 fusion's cut 4 aboard) answering
      **1018s green** — the two green runs bracket the wall's band,
      985-1018s. The ledger: 2b 728-758s (74% of the wall — the
      white-box battery wave), 2j 91-93s (the 17-param monster
      seat), 2e 70s (the batched fmt walk), 2i 41-42s, leg 1
      42-44s. The
      ten-minute contract is MISSED 1.64x, and one leg owns it: the
      decision (2b's waves move to tier 1, or the contract moves)
      is W.R20's own open cell — the number and the ledger are the
      input. **The cell CLOSED 2026-11-27 (session 199): 2b moved
      to tier 1** — the battery wave's own 728–758s exceeds the
      720s budget by itself, so no tier-0 composition containing it
      can meet the contract; the batteries fly whole at the
      pre-commit tier (whose skip line names the tier honestly),
      and the everyday gate answers ~260s by the same ledger.
      **The post-fmtbatch wall measured 2026-11-29 (session 204,
      the full tier-0 flight green 28/51 + 23 skipped): 242s** —
      leg 4's batch verb and 2e's batching ride inside, the wall's
      everyday band moves to ~240s. The
      tier-assignment is registry-only (the leg ids' tier column in
      `tools/gate.sh`); no target-coverage cell moved
      (targets.md §3's rows are the sandbox legs', which stay).
      The I5 fusion's interpreter win rides inside these
      numbers (the same wave was slower on every earlier flight).
- [x] **W.R21 — `panic_cov`: the catalog becomes a checked fact**
      (registered 2026-11-24). Both catalogs say **complete**
      (`docs/panics.md`'s header, `spec/spec.md` §3's title); the
      first run of this row's tool already finds **8 reachable
      messages with no row** and **4 rows with no anchor**.
      **The tool** (`tools/panic_cov.py`, wired as tier-0 leg `pc`,
      milliseconds): extract every literal message, diff both ways
      against the catalog, and diff the two catalogs against each
      other. Scan sets — (a) **compiler-inserted**
      `emit_panic(em, "…")` in `boot/src/*.c`; (b) **library-reachable**
      `panic("…")` in `boot/prelude/prelude.rho` and `std/*/lib.rho`;
      (c) **host**, by explicit anchor: `stack overflow`,
      `out of memory`. Every message is a string literal today
      (verified: no `panic(... + ...)` and no non-literal
      `emit_panic`), so a syntactic extraction is exact; a
      dynamically built message must be registered in the tool's
      allowlist with a reason so it cannot escape silently.
      Exclusions are explicit and one per line: boot's own trap
      strings (`wasm: …`, `memory.init: …`) are toolchain defects,
      not user behaviors.
      Three checks per run — **(1) code-only** (a reachable message
      with no row), **(2) doc-only** (a row with no message;
      `index out of range` is allowlisted as pending C1 until it is
      real), **(3) unanchored** (a current row with no entry in the
      page's own "where every row is pinned" table, which the page
      calls a defect in itself).
      **Backlog for the first run** — code-only: `assertion failed`
      and `assert_eq failed` (`boot/prelude/prelude.rho:238,243`),
      `thread: the spawn slot table is full`
      (`boot/src/emit_conc.c:132`; `type-system.md` §27 laws the
      64-slot table without a panic row), the std.sync capacity row,
      `rand: random_get failed`, `time: clock_time_get failed`,
      `the pattern is empty`, `the span is out of bounds`.
      Unanchored: `out of memory`, `eq cycle`, `hash cycle`,
      `thread: spawn refused by host` (§11's map names none of
      them). Catalog, anchor table, and tool land in one commit —
      the page's own law.
      *LANDED WHOLE 2026-11-25 (session 191, one commit — the
      page's own law held): `tools/panic_cov.py` + the 12-row
      `tools/panic_cov_test.sh` (mini-tree mutations, cap-wrapped)
      + gate leg `pc` (tier 0, milliseconds) + the catalogs and
      anchors aligned. The first real-tree flight found MORE than
      the registered backlog: both catalogs said COMPLETE while
      `the separator is empty` lived only in the docs page (spec §3
      had never gained it), the eight code-only messages all
      carried real pins or gained small fixtures (`assert`,
      `assert_eq`, `replace`'s empty pattern), the four unanchored
      rows gained their anchor rows, and — the sharp find — boot's
      UNSIGNED remainder guard names its panic `remainder by zero`
      (emit_divmod_uns's own ternary) while the signed seats, the
      comptime fold, and the self native road all say `division by
      zero`: a cross-road message-parity gap the catalogs' single
      `/0, %0` row misdescribed. The row split truthfully in both
      catalogs, `lang/rem_zero_test.rho` pins the boot side, and
      the unification rides A11's backend-guard landing (its cell
      carries the cell now). The allowlists self-heal: a pending
      row that becomes code-backed, or an allowlisted dynamic site
      that goes literal or moves, trips the leg until the entry is
      retired.*
      *Cut 2 landed 2026-11-25 (same session, read-only over libs/
      so the ring law holds): scan set (d) — the self compiler's own
      trap minters (`oob_trap`, literal-bearing `Term.Trap`, the
      native trap seats' message arg; the wasm backend joins at
      A11's heal). The census: 16 boot + 8 self-minted + 4 host =
      22 reachable messages, every catalogued row covered. Two
      self-minted traps are reachable ONLY through a compiler
      defect (`match: unreachable fallthrough`, `proc: exit never
      returns`) and carry INTERNAL_TRAP_ALLOW entries that say so
      out loud, retiring if either ever becomes a real row; the
      battery is 15 rows.*
      *Cut 3 landed 2026-12-02 (session 212, tools-only — the
      catalog's fixture anchors become checked facts): check (4),
      ANCHOR RESOLUTION — the pin table's citations are now judged
      against the tree, not echoed. Every fixture-shaped token in a
      pinned-by cell (a leading `tests/` subdirectory is the
      discriminator) must RESOLVE — an exact `.rho`, a bare stem
      (its `.rho`, its `_test.rho`, or its whole prefix family), or
      a `*` glob — and every resolved message row must still be
      ASSERTED by some resolved fixture's `// err:` pin (a
      non-backticked first cell is a label row — the defect-named
      A9 row — keyed by its text, its citations still resolved). A
      dead token, an unbacked message, or a row no fixture pins
      trips the run; the prose rows (rand/time/spawn-refused — host
      contracts no fixture can force) register message-keyed in
      PROSE_ANCHOR_ALLOW with the page's own reasons, entries
      retiring when the row gains a fixture. The first flight found
      one real row: `unwrap on empty`'s anchor cited
      `lang/panic_test` (asserts `deliberate`) and
      `lang/prelude_methods` (an exit-0 surface row) — neither ever
      asserted the message; the anchor heals to
      `corpus/081_panic_unwrap_test.rho`, the one fixture that
      pins it. The battery grows 16 → 20 rows (dead / unbacked /
      stale-prose / family-glob), the gate's sc comment re-counts.*


Sequencing of the new register (the user directive: windows last,
the rest soon): the 0.3.0 tag closes → **N1.d1** (smallest,
user-visible) ∥ the speed arcs already in flight (I-1..I-4, C-1..C-4)
→ **W.weak** (closes a spec gap; unblocks the leaking stdlib shapes)
→ **N1.d2** (debugger seat) → the 0.4.0 window carries
**W.register + W.ffi-native** together → **W.ulc** → **0.5.0
windows**. The 0.4.0 window's own order (registered 2026-11-10,
session 142): the **W.0.4.0** decisions first (docs-only), then
**A/B** in one front-end window (one canary re-pin) → **C** one
migration commit → **D** → **E** → **F** → **G** the release cut;
the release-aware no-partial-landing law moves only deferrable
stragglers whole to 0.5; native C ABI and the compatibility-sensitive
core decisions cannot move while the release mission stays unchanged.

## The mission

rho is a small, hand-forged systems language whose core promise is
**zero undefined behavior**: every violation is a defined panic, every
corner is specified. One binary toolchain, reference-counted memory,
deterministic compilation (same input → byte-identical output).

The language's shape — the binding law of `spec/` — in brief:
struct types are **non-null references** (there is no `new`, no
pointer type former, no dereference); equality is **Eq everywhere**
(slotwise defaults, home-module impls replace them) with **no
identity comparison** — addresses are never observable; `mut` is a
**declaration-site view** on handle bindings; there is **no `dyn`**
in 0.1.0 (the keyword stays reserved); the allocator **reclaims**
(zeroed on reuse, weak-count-gated).

The version ladder (spec §10): **0.1.0** tags when boot is done and
freezes the language surface; **0.1.x** is standard-library
completion only — additive, boot takes bug fixes and std's
kernel-mechanism surface, never language law; **0.2.0** is
self-hosting — the compiler rewritten in rho, in strictly 0.1.0
rho, compiled by boot to **one wasm module**, with `rho-boot`
released prebuilt for darwin/aarch64, linux/arm64, and linux/amd64;
later evolution happens only on the self-hosted compiler. **0.4.0 is
the final planned source-breaking window**; subsequent work follows
[`docs/evolution.md`](docs/evolution.md), including its narrow defect
carve-out and its docs-first integration procedure.

The delivery order is fixed:

1. **boot** — a complete rho → wasm compiler in C supporting the verbs
   `build` / `check` / `fmt` / `run` / `test`, with exactly one
   backend: **wasm32/wasi**. Nothing else starts before boot is done.
   Boot done = tag **0.1.0**; the language surface freezes there.
2. **standard library** (0.1.x) — the basic packages first (io,
   collections), then the rest (utf8, json, wasm). Additive only;
   nothing else rides the 0.1.x line.
3. **self-hosting + releases** (0.2.0) — the compiler rewritten in
   rho (strictly 0.1.0 rho), compiled by boot to one wasm module,
   graded behaviorally against boot; `rho-boot` released prebuilt
   for darwin/aarch64, linux/arm64, linux/amd64.
4. **rho-pkg** (0.2.x) — the package manager; 0.1.x is stdlib-only,
   so this is post-self-host work.
5. **LSP and editor plugins** (0.2.x+) — on the frozen grammar;
   lands before the native backends (re-ordered 2026-10-01).
6. **native backends** (**0.3.0**; scheduled 2026-10-07, was "0.2.x+"
   by label only) — self-hosted side only (std-library components;
   the language never changes). Followed by the **0.4.0 register**
   (`W.register`).

## Reset — the from-zero restart

The plan and the tree both restart; only the history is preserved,
elsewhere. A first implementation pass (2026-09-27, waves B0 →
B7.5d; the wave-by-wave log lives on the backup branch) ran under
an earlier, retired spec — the value/box model with `new`, `*T`,
unary dereference, and dyn — and was green under its own law (52/52
selftests, 39/39 fixtures, wasm-validate clean, wasmtime +
in-process agreement, determinism). The language has since been
re-constituted on the current spec; the first pass implements the
retired law and **none of it rides `master`**.

- **The backup branch.** The complete first pass — sources, tests,
  tools, history — is preserved on `backup/first-pass`. It is
  in-repo reference of exactly the standing of the external
  reference project: its design lessons inform the waves, its
  corpus programs and fixtures adapt as test data, but no
  implementation code is copied onto `master` — every wave is
  written fresh against `spec/`.
- **`master` starts from 0.** The first commit is the documentation
  alone (roadmap, spec, README, docs). Every toolchain file lands
  with the wave that builds it, tested in the same commit — so no
  two laws ever coexist in the tree and no green tick ever refers
  to the retired law.

## Working protocol (every phase, no exceptions)

- Expand each phase into small TODOs **in the phase's own file under
  `docs/roadmap/`** before starting it (and update this file's map in
  the same commit). Each small TODO is one commit, message in English
  prefixed with the TODO id (`B4.2: checker — overload resolution`).
- **Every commit carries its tests, and they pass.** A red test blocks
  the commit. No skipped / ignored / known-failure markers anywhere,
  ever. A problem is fixed in the commit that triggers it or the
  commit does not happen — **no leftovers drift into later steps.**
- Mark a TODO `[x]` only in the commit that completes it (or the next
  one at the latest). Never mark ahead of the work.
- Every test run is time-capped; no unbounded waits.
- Any path that overwrites an executable writes to a temp file and
  renames.
- Determinism is checked continuously, not audited once at the end.
- **File size law**: no source file exceeds 2000 lines. When one
  approaches the limit, split it along a real architectural seam.
- Commit messages, code comments, and documentation are in English.
- **Compatible evolution**: every proposal classifies its source,
  behavior, API, ABI, CLI, and package-resolution impact before spec or
  code changes. Unresolved designs live under `docs/design/`; accepted
  designs alone become spec law. See [`docs/evolution.md`](docs/evolution.md).
- Default branch is `master`.
- **The roadmap is split** (2026-10-11, row **D1**): a new row lands in
  its phase's own file under `docs/roadmap/`, never here; this file
  carries the protocol, the map, and the open-row index. A phase file
  is created, renamed or split only with this map updated in the same
  commit.
- **The session log lives in `docs/status-log/`**, newest entry first,
  in the live file its heading names; entries are written in the same
  commit as the work. Plan text never goes into the log, and log
  entries never become rows.
- **Docs size law**: no file under `docs/` (nor `spec/`) exceeds 2,000
  lines, and a roadmap or log file is cut at ~1,000 lines along a real
  seam (phase boundary, session-date boundary). Content is moved
  **verbatim** — ids, wording and pins untouched — so no commit
  message or code comment loses its referent.

## Phase D — the documentation restructure (docs-only; no code)

- [x] **D1** The monolith split (2026-10-11). TODO.md 9,107 lines →
      this index + nine phase files (`docs/roadmap/`) + five era files
      (`docs/status-log/`) + `docs/status-log.md`. The move is
      verbatim, and was proved by a per-block diff against the
      pre-split file (`git show <pre-split>:TODO.md`): of the old
      file's 8,860 distinct non-blank lines, **13 differ**, and each is
      accounted for: 6 are the old title block (folded into the index
      header), 3 are the reworded "expand a phase into small TODOs"
      protocol bullet (it now names the phase files), 2 are Phase N's
      "it sits ABOVE Phase W in this file" pointer (a phase file has
      no sibling phases; it names the log file instead), 1 is the
      **duplicate `## Status log` heading** — the log had been cut in
      two by an accidental repeat at the old line 7,907, mid-stream,
      with the entry style switching from `###` headings to `-` bullets
      across the seam — and 1 is the dropped "latest" marker on the
      session-31 heading, which this commit's entry supersedes. That
      seam defect is closed by the split. Also
      closed: the rot-prone positional reference
      `sed -n '1525p' TODO.md` in `docs/production-plan.md` §14, now a
      `grep` on the phase file that cannot rot. **Docs-only row: no
      tool ships here** — the structural guard is D3.
- [x] **D2** Thin the two live mega-rows (2026-10-12). The
      landed-slice records of `phase-n-native.md` (2,195 → 87
      lines) and `phase-w-production.md` (1,583 → 204) moved
      VERBATIM into four dated archives under `docs/status-log/`
      (N1.0 slices 1–11 / H1a→H3; W pre-0.2.3 / the 0.2.3 series),
      each proven verbatim by byte-slice reconstruction against
      the pre-move files; the rows keep one pointer per slice and
      a NEXT summary, the live view is the plan plus what is
      next. The archives are indexed in `docs/status-log.md`.
      Nothing was deleted or reworded — ids, pins and defect ids
      survive, so `grep -rn '<id>' docs/` still resolves.
- [x] **D3** A structural guard for the split (2026-10-12) —
      shipped as gate leg 14 (`tools/gate.sh`, pure shell, <1s):
      the map's links resolve, no `docs/`/`spec/` file over the
      2,000-line hard cap nor roadmap/log file over the
      1,400-line soft cut, exactly one live log file whose first
      entry is dated, no duplicated `##` headings within a file,
      and every open row id indexed here is defined in a phase
      file (the D rows are TODO.md-local by design). The guard's
      first run caught its own two over-strict rules (the id
      pattern demanded a closing `**` that suffixed ids like
      `W.next (0.2.3)` lack; the D rows' TODO.md-local
      definition) — fixed before landing.
