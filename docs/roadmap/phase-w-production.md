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
      [The wave's landed records — the docs-first settle, h2
      the checker surface, h3 the concurrent test protocol, h4 the
      wasi-threads profile whole (the atomic family, the spawn
      anchors, the allocator lock, the canary regen) — moved
      VERBATIM to
      [2026-10-08--10-19-w-0-2-3h-threads-records.md](../status-log/2026-10-08--10-19-w-0-2-3h-threads-records.md);
      the open tail: the native threads lane rides 0.3.0's N1.x.]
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
      [CUT 1 (the audit + the heap-bump probe + the cycle fixtures +
      the sentinel + the park/copy/overwrite laws) LANDED 2026-10-27
      — record moved VERBATIM to
      [2026-10-27--11-02-weak-cut-records.md](../status-log/2026-10-27--11-02-weak-cut-records.md).]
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
      [CUT 2(a-1) weak.none + the zero-safety law LANDED 2026-10-31
      (session 106) — record moved VERBATIM to the same archive.]
      [SHAPE (ii) the weak.from deferral + the operand parity heal
      LANDED session 113 — record moved VERBATIM to the same
      archive.]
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
  [THE RUNG-(3) DESIGN ROW (2026-11-06 night, docs-first per the
  root's own verdict — "variable identity beyond names", the
  two candidate mechanisms measured against tonight's tree):
  (A) ALPHA-RENAMING AT INSTANTIATION — the callee's tvars get
  FRESH NAMES at every instantiate before unify (a deterministic
  per-checker counter; the subs table then never aliases). Blast
  radius: boot's instantiate/clone path + self's instantiate_with
  (which tonight's split seats in its own module, inst_family
  pending the loader row) + the fresh-name source threaded
  through the checker state — the unify sites THEMSELVES stay
  name-keyed and untouched (boot's 11 sym_eq-on-var sites, the
  self side's ty_gsub/ty_gparamize family); the risk class is
  RENDER drift (fresh names leaking into diagnostics/dumps —
  typarity and the diag needles pin every render).
  (B) ID-CARRYING TVARS — Ty's var gains an identity (a u64 at
  mint), every name compare becomes an id compare. Blast radius:
  every Ty.Var site tree-wide (self: 16 sites beside the gsub/
  gparamize family; boot: 11 sym_eq sites), the CK CACHE'S TYPE
  SER (ckcache's Ty.Var rows — ids must ride or the cache
  aliases across processes; a cache-key bump, the vintage law's
  plain-miss heal), and the DUMP PARITY (typarity byte-pins the
  rendered types — ids must not leak into renders). THE ROW'S
  OWN PICK: (A) first — the smaller, render-local surface, no
  cache-schema ride, and the instantiate seam is exactly where
  the aliasing is born; (B) registered behind it if the render
  discipline proves heavier than the id plumbing. Both roads
  re-fly the rung's two proven failure modes (the deref hang,
  the occurs false-refusal) as their acceptance: the patch that
  could not exist under name-keying must exist under identity.]
  [PICK (A) LANDED WHOLE session 132 (2026-11-07, both roads,
  four commits): THE IDENTITY LAW — a callee's tvars enter every
  unify dance under FRESH names ('#T<n>'/'#O<n>' — '#'
  never appears in a source identifier), so the name-keyed
  substitution regains variable identity with ck_subst_ty and
  ck_unify/ty_gsub untouched (boot: the per-check-counter core
  with ren/subs/back tables, the read-out wash, and the
  declared-keyed projection for every consumer crossing the
  seam — bounds verify, the enum payload checks; self: the
  STATELESS per-candidate spellings — the binding vectors are
  positional, so the fresh keys live only inside the dance).
  SEATS: boot's pick_overload + the method lane + the enum and
  struct literal lanes + ck_subst_ret; self's free-fn and cf
  method lanes + the associated lane (owner '#O' / own '#T',
  the pre-bound owner entries unreachable by the caller's
  same-named vars) + the §25 template-ctx rebind (the
  double-wrap root: the owner's vars now bind BEFORE the Self
  graft, so the grafted caller vars are never re-bound) + the
  literal lanes GAINING the unify discipline (exact-compare
  was weaker than boot) + unify_into's Weak/Shared/Atomic arms
  (boot's law mirrored, the one-cut law honored — the arm and
  the identity landed together). THE ACCEPTANCE, answered by
  construction: both failure modes are GONE — the deref-hang's
  program (the push wall) and the occurs-false-refusal's
  program (the want-driven default's T := weak[T'] binding)
  both check GREEN on both roads with NO deref/occurs patch at
  all — under identity the binding chain never regresses
  through the recursive arms (the callee's fresh key cannot
  appear inside its own binding) and the occurs check's false
  self-reference cannot exist (the caller's T is never the
  callee's key). The entry-deref discipline stays UNNECESSARY
  (registered: land it only when a real program demands it —
  a fresh var bound to a chain containing ANOTHER fresh var of
  the same dance is the shape that would need it; the seams'
  binding values are caller-side types by construction).
  WITNESSES: suite 498/498, selftest 2285/0, typarity 188/188
  byte-parity, battery_front 54/54 + battery_stmt 50/50, BOTH
  canaries byte-identical through the whole arc (no re-pin
  ever — the fresh spellings never reach output), the floor
  rows riding the re-host. (B) stays registered as the
  alternative mechanism; the pick-(A) answer is now measured —
  the render discipline cost NOTHING (typarity held byte-exact
  throughout).]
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
      [THE PEEK-KEEP HOLE (the keep dies on every match exit, both
      roads) LANDED session 113 — record moved VERBATIM to the same
      archive.]
      [THE SET-HOLE (the old view's wrc at the element store +
      self's elem-width parity heal) LANDED session 113 — record
      moved VERBATIM to the same archive.]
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
      [THE READ-ARM (the discard seat, the four read seats, the
      weak-cell stride fix) LANDED session 114 — record moved
      VERBATIM to the same archive.]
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
  [THE LADDER FLOWN (2026-11-03, sessions 115–118): CUT 1 whole
  (the conversion, both roads, the operand-park law beside it);
  CUT 2 the inline-aggregate conversion — tuples and arrays own
  their managed elements (reads retain, the projection a SELECT,
  deaths release, the array-rep fill per-cell) with the capture
  seats healed; CUT 3 the WALKER FAMILY whole — struct
  tuple/array fields (the WAggRel act, precomputed steps at byte
  offsets, plans recursing), the []Tuple slice-cell counting law
  (literal move-in, make-fill per-cell-past-first, overwrite
  old-release, copy per-cell retain, the stamped block death),
  and the []Enum elem-walker ROOT: the json tree-scale
  corruption was never the walker body — the SLICE-COPY seat's
  copy-aliasing hole (json.parse's items() copies stamped
  nothing and retained nothing; the source's death released
  payloads the copy still referenced — the encoder's garbage
  tags). Enum kinds ride the SAME steps machinery as aggregates
  (one ERelEnum step at offset 0) — no distinct enum arm on
  either backend. CUT 4's spec retirement LANDED (spec.md §1's
  managed-values bullet + type-system §11/§22-6/§23-6 — the
  pre-S1.3 borrow law retired, the ownership law written);
  REMAINING under CUT 4: the fn-return tail audit, the cycle
  fixture's Option move, the weak/release-aware RC re-measure,
  the 48-byte Vec buffer divergence — ALL FOUR since landed or
  resolved (the first three session 119; THE 48-BYTE VEC BUFFER
  DIVERGENCE HEALED, proven 2026-11-06 session 128: the old
  Vec-kids cycle shape and a minimal push fixture both build
  BYTE-IDENTICAL wat on the two roads, and the wat-census
  counts agree — cured somewhere in the sessions-107–119
  emission fixes, most likely the elem-width parity heal; the
  registration is retired, not parked).]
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
  [CUT 1's BOOT ROAD LANDED (session 115, 2026-11-02 — the
  conversion whole on the C compiler, one green step of the
  two-road cut; self's low_* port follows in the same session).
  THE HELPER: enum_has_managed / ty_is_managed_enum (the seat
  guard — programs without managed-payload enums emit
  byte-identical code, the Option[i32] world untouched) and the
  two walk flavors — emit_enum_ref_walk over a row parked in
  slots and emit_enum_ref_walk_mem over an address on the stack
  — each a tag-compare chain over the managed-payload variants
  (struct refs k.retain/k.release through the keep/drop pick,
  buffers sretain/srelease on the pair's ptr lane, nested enums
  recursing). THE SLOTS WALK reads every lane through the
  lane-conv bridge to i32 (a payload slot the variant
  unification widened to f64 — Json's Num over Str's ptr —
  pushes a wide value under an i32-typed kernel call otherwise;
  the literal-lane bridge law). THE SITES: the copy seats
  (ND_PATH's tail, ND_FIELD's row push, emit_index's element
  read, tuple/array projections, the closure capture copy-in and
  read, the make-fill's per-cell retain for i>0 — one fill +1
  cannot serve N cells, the rc road's own law) and the death
  seats (emit_value_release's enum arm — scope ends, params,
  overwrites whole; emit_discard_value's park-and-walk; the
  field-store and element-store old-value walks; the struct
  walker's enum-field arm; the closure walker's). THE SCRUTINEE:
  a managed-payload enum park owns its +1s on EVERY exit — the
  peek-keep ent law one kind wider (the ScopeEnt planted at the
  park, the tail release + pop). TWO FLIGHT FINDS, both fixed in
  the landing: (1) THE PEEK-KEEP DOUBLE RELEASE — a weak.get()
  scrutinee's Some payload +1 IS the peek's keep (the get
  absorbed it at the ctor); the match tail's walk must not fire
  for peek scrutinees (032_weak_test's target died at the match —
  the peek release at the tail owns that death whole); (2) THE
  ELEM-WALKER CORRUPTION, REGISTERED FOR CUT 3: the enum
  slice-elem walker family (the []Enum block death walk) corrupts
  at tree scale through json — props2 exhausted its fuel budget
  and the encoder read garbage tags; stamped-but-empty bodies
  run green, the body itself verified lane-correct line by line
  (stride = elem_width, len/stride cells, tag tests, per-variant
  releases) — the root stays open; []Enum blocks free directly
  (their payload +1s leaking as today) until CUT 3's
  walker-family join (the ladder's own placement of the
  Vec-element deaths). THE PRE-EXISTING FIND, registered beside
  the 48-byte divergence: TUPLE and ARRAY bindings of MANAGED
  elements never release at their scope end (both roads, drops=0
  for a `(Inner, Inner)` let — the tuple-death hole, CUT 3's
  family too). ACCEPTANCE: tests/lang/enum_payload_release_test
  GREEN (drops=1, bump 65856→65712 — the leaked payload's fall
  pinned); the per-seat witness 7/7 (scope end, overwrite, field
  death, elem death — the last still owed to CUT 3 — field
  assign, element set, param death); the census over the
  copy-heavy fixture retain 6→11 / release 6→20 (the conversion
  sites live); the canary re-pinned ONCE (seed.wasm 17346→17474,
  +128 — the Option[Node] walk code; sha 2fb214e5…); TIERS:
  selftest 2277/0; suite 464/464 (json + props2 green); battery
  ir 11/11, native 36/36, stmt 50/50, front 54/54, wasm 15/15,
  selfrun 29/29, floor 31/31, opt 10/10, tail 24/24, inc 8/8,
  ckcache 17/17; fmt fixpoint green.]
  [CUT 1's SELF ROAD FLOWN AND REVERTED GREEN (session 115's
  window tail, 2026-11-03) — the port is SITED and the findings
  registered for its own flight. THE PORT (lower.rho whole, all
  sites): the helper pair — low_enum_ref_walk over a vreg-parked
  row and low_enum_ref_walk_mem over an address (the hash_fold_row
  diamond as the emission shape; every lane read bridged through
  SlotGet/SlotSet's own kf→kt law — a variant-unified f64 slot
  never rides a ref-typed op) — plus the seats: the low_path
  read, low_field's row load, low_index's element read, the
  tuple/array projections, low_discard_val, BOTH bind-death
  replays (pop_scope_effects + the fn epilogue), the local
  overwrite, the field/element/array store old-releases, the
  make-fill's per-cell retain, and cap_store's capture retain.
  THE SCRUTINEE: the peek-keep stack widened one kind (KeepEnt
  gains ety — an enum park releases tag-dispatched at the join
  and every divergence path through emit_peek_releases's walk
  arm, never a peek scrutinee — boot's 032 law held green on
  self). THE GREENS at the revert point: the probe drops=1 BOTH
  ROADS; D1/D2/C6/C7 seats; 032_weak_test; the self canary
  builds; selftest 2277/0 and the suite 465/465 on the reverted
  tree. THE TWO ROOTS the revert rides (the no-half-conversion
  law — a corrupting landing is worse than a registered gap):
  (1) THE MATCH-CFG CORRUPTION — a BUF-payload enum (Bag's
  []i32, enumstr2's strings) through a match-heavy program reads
  WRONG LANES (is[0] printed the dispatch selector, 11 vs 10 —
  the pristine road green); the Buf2-op dst row law was found
  (a Retain on a Buf2 temp must emit_at the 2-lane row — a bare
  emit parks one reg and the dst+1 write clobbers the neighbor
  vreg) and fixed, but the corruption persisted — the walk's
  diamonds interleave the match's br_table arm chain, a CFG seam
  the window could not fly; (2) THE REGISTRY-ORDER SUSPICION —
  the seat guard's elay_of_ty_w resolves layouts at sites the
  old road never resolved, shifting the es registration order
  (session 108's entries-image law class) — the guard needs a
  lookup-only probe (no registration side effect) or the
  id-assignment must be proven site-order-invariant. BESIDE
  THEM: THE COMPILE-COST LAW — the walk-at-every-exit (the keeps
  law, boot's ent twin) balloons interpreted compiles of
  enum-heavy programs (json and props2 through the self road
  exhausted 2^33-2^34 fuel where the pristine road compiles in
  seconds) — the shared-release-thunk shape is the registered
  remedy candidate (one helper fn per enum kind, the exit paths
  call it). THE NEXT FLIGHT'S SHAPE: the sites are done and
  green in isolation; land (a) the CFG seam (the match lowering's
  block accounting around inserted diamonds), (b) the pure
  guard, (c) the release thunk — then the walker-family joins
  (the deferred WEnumRel act: lay + irser + the wasm irgen + the
  NATIVE walker codegen in driver/lib.rho) ride with CUT 3's
  elem-walker investigation whole.]
  [THE JOINLESS LAW, found on the re-flight (session 115's
  window tail): the self irgen lowers a 2-predecessor JOIN as a
  scratch write + br_table (ONE shared fn-level scratch — the
  match's arm dispatch rides it too), so an inserted diamond
  with a join competes for the scratch — the walk is JOINLESS by
  construction (no phi to carry: the release body falls into the
  skip block, nxt carries on; hash_fold_row keeps its join only
  because the accumulator is a real phi). FLOWN: the joinless
  restructure reads clean in the wat (the bag fixture's arm
  chain) but the runtime over-release PERSISTED past it (the
  slice block freed early and reused — the len lane reads
  correct, the data word does not) — the counting structure
  itself needs the IR dump's eyes (dump_ir exists un-wired in
  driver/lib.rho — "the debug verbs H1.14 owes" — wiring it to
  the selfcli request channel is the re-flight's first tool
  move). Reverted green again; the tree stands at commit 4.]
  [THE ROOT FOUND (the re-flight's second pass, with dump-ir
  live): THE IRGEN'S BLOCK-NESTING ACCOUNTANCY. The evidence
  chain: the SSA is BALANCED (the bag fixture's runtime path
  retains 2 / releases 2, the slice never freed early — the
  counting trace clean); the WAT diff pristine-vs-port shows the
  port's fn head grows SIX nested blocks and the br_table 10→16
  arms, with the pre-existing dispatch's scratch writes and br
  depths shifted (an arm's `const 5; local.set 0; br 9` becomes
  `const 1; local.set 0; br 16`) — one branch lands on the wrong
  arm and the wrong block's value prints (is[0] = the selector
  11). The irgen lowers every IR block as a wasm block at the
  fn head with a shared scratch + br_table dispatch; INSERTED
  blocks (the walk's diamonds) shift the accounting and some
  pre-existing branch's depth or index misses. THE FIX SHAPE:
  the irgen's depth/index derivation for dynamically inserted
  blocks (a real irgen row — every program rides it, so the fix
  needs its own flight with the corpus behind it). THREE LAWS
  the flight banked beside it: the JOINLESS walk shape (no phi,
  no shared-scratch contention), the JOIN POP LAW (the match's
  join retires its keep entries — nkeeps = keep_base — or a
  later return re-emits the release: the triple-release the
  first pass hunted), and THE BUF2 DST ROW LAW (emit_at into the
  2-lane row — a bare emit's dst+1 write clobbers the neighbor
  vreg). The instrument (dump-ir) is commit 6; the tree stands
  green.]
  [THE IRGEN ROW FLOWN (session 116, 2026-11-02) — THE TOWER IS
  SOUND; the registered mechanism is DISPROVEN and the hunt
  re-aimed. The row's own flight is libs/compiler/battery_irgen.rho
  (seven white-box rows, green whole): hand-built IrFuncs whose
  CFGs carry every inserted shape — a diamond threaded mid-chain
  into a match-style arm chain, a 22-block CFG with diamonds on
  every other arm (the 10→16 seam itself), a loop back-edge riding
  through an appended diamond, a diamond feeding a param'd header
  (the self-tail rebind), a four-level tag-compare walk under a
  match arm with a nested release diamond, early returns before a
  join, and a byte-determinism row — each gen'd through gen_module
  and run on the in-process interpreter with the observed value
  pinned. THE VERDICT, structural and behavioral: the tower's
  derivation is POSITION-UNIFORM — loop_depth is n−bi for every
  body (irgen_base.rho), the br_table's arms are 0..n at the head,
  set_args feeds the target's params per edge, and NO depth or
  index is baked anywhere a later-inserted block could shift;
  appended blocks (new_block's only shape) cannot misplace a
  pre-existing branch. The re-flight's WAT evidence re-reads clean
  against this: a POSITIONAL diff of two WATs whose bodies
  renumbered aligns DIFFERENT bodies (an arm's `const 5` vs
  `const 1` is the port's own renumbered edge, both legal), while
  is[0] = the selector is the CLOBBERED-VREG signature — the BUF2
  DST ROW LAW's own family (a lane parked in the wrong slot of a
  multi-lane row, the neighbor vreg still holding the tag), not a
  CFG seam. THE RE-FLIGHT'S RE-AIM: the remaining defect sits in
  the PORT'S OWN vreg-row discipline (the walk helpers' emit_at
  sites over multi-lane rows) or its edge-arg threading — hunt it
  with dump-ir + a BLOCK-KEYED wat diff (never positional), then
  land the port whole with the pure guard and the release thunk
  as registered.]
      [CUT 1's SELF ROAD LANDED WHOLE (session 117, 2026-11-03)
      — the conversion on the self compiler, and the hunt's
      registered defect NEVER APPEARED. THE SHAPE: the walk emits
      per-variant JOINLESS diamonds (tag compare → body → Br into
      the skip block, no params — the banked law) with every lane
      read through SlotGet's stored-lane→dst bridge; the buffer
      retains ride the PTR lane's own k.sretain/k.release kernel
      CALLS (no 2-lane dst anywhere — the BUF2 DST ROW LAW dodged
      by construction, the class the two re-flights hunted); rc
      lanes read into ir_ty-typed temps so Retain/Release route by
      type. THE PURE GUARD ANSWERED STRUCTURALLY, not by a probe:
      assign_es already pre-registers EVERY enum layout before any
      fn lowers (the completion law's enum half), so elay_lookup
      (key-only, no registration) never misses and the es order is
      program-deterministic — the registry-order root cannot
      arise. THE SEATS: the read arms (low_path, low_field's row
      load, low_index's element read, both tuple/array projection
      arms, low_cap_read) gain the retain walk; the death arms
      (pop_scope_effects AND unwind_to's divergence twin — the
      scope end and the param death ride both; low_assign's
      overwrite; low_discard_val; the field/element/array store
      old-releases through the walk's memory flavor over the OLD
      row before the new lanes move in) gain the release walk; the
      make-fill gains the per-cell retain for i>0; cap_store's
      copy-in retains. THE SCRUTINEE: KeepEnt widened with ety —
      a managed-payload enum park rides the peek-keep stack
      (never a peek scrutinee, boot's 032 law), released
      tag-dispatched at the join and every divergence. THE JOIN
      POP LAW FIXED LIVE with it: nkeeps now RETIRES to keep_base
      at the match join (a pre-existing latent double-release —
      stale keeps re-released at every post-match divergence).
      THE STALE-VTAG FIND (live, fixed in the landing): the first
      verification round ran the CLI self road through the
      UN-REKEYED inc store — warm fragments from the PRE-PORT
      compiler mixed with port fragments (the probe printed a 48-
      lower bump that the in-process battery road contradicted);
      the vtag re-key (16797124669144770694) is the landing's own
      first law, and the roads CONVERGE on the probe at boot's
      exact pin (66144 — no first-Vec divergence on this
      fixture). THE CORRUPTION CANARY: enumstr2's Bag reads `items
      10 3` through the port — the two re-flights' defect was
      never reproduced by this port's shapes. ACCEPTANCE: the
      probe fixture GREEN through self for the first time (the
      pre-port self road TRAPPED on it, exit 1) + the battery
      rows (battery_selfrun_floor 33/33: the probe row pins drops
      1/1/2 + bump 66144 + the enumstr2 canary row); the floor
      re-host 25/25 both through the CLI (fresh vtag) and
      in-process; selftest 2277/0; boot suite 465/465; battery_ir
      11/11, irgen 7/7, native 36/36, inc 8/8, ckcache 17/17;
      seed.self.wasm re-pinned ONCE (25188→25603, sha cacca9c8…,
      double-build deterministic); seed.wasm HOLDS (boot road
      byte-untouched). THE COMPILE-COST LAW MEASURED, NOT
      BALLOONED: json through the interpreted self road 22.6s →
      34.3s (1.52x, completes at 2^36 fuel where the re-flight's
      estimate said 2^33-2^34 exhaustion — the joinless walk plus
      the park's single keep per match kept the IR linear); the
      release thunk stays REGISTERED for CUT 3's window (the
      interpreted road is not gate-load-bearing for json-class
      programs — the floor rows and the canary carry the load).
      CUT 3's register stands beyond the join: the []Enum
      elem-walker root, and the tuple/array binding deaths.]
      [THE WALKER-FAMILY JOIN LANDED (session 117's window tail,
      2026-11-03) — CUT 3's first half, both backends, all three
      roads green. THE ACT: WalkAct.WEnumRel(off, ERelPlan) — the
      plan is the PRECOMPUTED walk (per managed variant, the
      ordered release steps at byte offsets, nested plans
      recursing) so the backends resolve NOTHING at gen time (the
      irgen owns no Ck). THE ONE LAW: lay.elay_managed is the
      single managed-classification (lower's elay_has_managed
      delegates; the seat guard and the walker act cannot drift).
      THE SEATS: walk_acts_for classifies enum fields (a
      throwaway es resolves the ELay — content-identical, the act
      carries data never identity); layout_of's walker FLAG gains
      the managed-enum arm (the missed flag was the first flight
      find — the walker never registered); the closure path
      widens TWICE (the managed gate AND the caps list — the
      second find: the box walker never seated); irser serializes
      the plan (tag 4, both the wdelta stream and the digest);
      par.rho's fork stream carries it. THE BACKENDS: the wasm
      gen_walker_fn emits boot's walk_mem shape over parked
      locals (byte-identical to boot's Holder walker, verified in
      the WAT); the native synth restructures to MULTI-BLOCK
      walkers (the NsWalk ctx — block ids are list positions,
      every block pushes in id order and fills through the
      aliasing entries) with the joinless diamonds per variant.
      THE VALIDATION FIND, caught by the gate's wasm-validate
      leg (2c) — the one instrument the batteries cannot be (the
      in-process interpreter is deliberately lenient): the wasm
      walker's If rode instr(WOp.If, 0x40) — the imm encodes as a
      TYPE INDEX, not the void byte, so every walker-carrying
      module left validation (eqengine first; the wasmtime MINT
      refused the selfcli module the same hour — wasmtime
      validates on load); the fix is void_ctrl(WOp.If). THE
      NATIVE FLIGHT FIND, caught by the synth's own IR dump:
      the diamond's BrIf was OVERWRITTEN by the body's exit Br
      (cur never advanced to the body block — the walker's b0
      ended a plain Br and the body kept its placeholder Ret; the
      dump showed it in one read, the fix is cur=body). ACCEPT-
      ANCE: tests/lang/enum_field_death_test.rho GREEN ON ALL
      THREE ROADS byte-identically (boot wasm, self wasm, self
      native — the struct-enum field AND the closure capture both
      release; the roads CONVERGE at 66016); the battery row
      pins it; suite 466/466, selftest 2277/0, batteries ir
      11/11 + irgen 7/7 + native 36/36 + inc 8/8 + ckcache 17/17
      + floor 34/34; seed.self re-pinned at the join (sha
      2912eb48…, double-build deterministic), seed.wasm HOLDS;
      vtag re-keyed (113619283426086184).]
      [THE OPERAND-PARK LAW (session 118, 2026-11-03) — CUT 3's
      second half opens with the consumer seats CUT 1 never
      owned. THE FIND (live, both roads byte-identically): `==`
      on managed-payload enums parked both operand rows — whose
      reads RETAIN under the conversion — and released NOTHING
      after the compare; the leaked retain pinned the payload's
      rc above 0 forever (probe: drops=0 where 2 owed, the Drop
      hook never ran). THE LAW: an operand park consumes the
      row's own +1s — the eq (and `as`, whose parked row leaked
      the same way on BOTH roads) releases after the result,
      PEEK-GATED: w.get() rows own nothing (the 032 law — the
      get's Some is a peek under the wrc pin; the match
      scrutinee's keep is the one owner). TWO FLIGHT FINDS: (1)
      the ungated first cut flipped weak_during_drop_test's
      output order (the drop fired inside the printf's argument
      evaluation); (2) self's peek gate first matched
      NodeKind.Call — method calls parse as NodeKind.Method, so
      the gate never took; the CLI check (exit-code only, output
      discarded) read green while the floor battery's in-process
      row was the one instrument that saw the over-release — the
      one-word fix. THE PARITY HEAL beside it: self's checker
      refused the whole instantiated-enum `as` surface (the old
      args-empty guard; the spec says "enum_value as i32 yields
      the tag") — dropped to the EnumDecl check, typarity
      176/176 re-pinned, self's lowerer already carried the
      tag-read row. ACCEPTANCE: enum_eq_release_test (binds eq,
      literals ne, the byte-law row, the read-then-die row) +
      enum_as_release_test GREEN both roads; the gate GREEN
      whole (selftest 2277/0, suite 467/467, floor 34/34,
      typarity 176/176); seed.wasm and seed.self both HOLD
      (dba3cf17… — a false mirror re-pin was caught by leg 2f
      and reverted: the leg's canary is zz_canary over the seed,
      never the selfcli mirror); vtag 9668332565083028946. THE
      REGISTER for the arc's next cuts, sited and probed: the
      TUPLE/ARRAY inline-aggregate conversion (the spec's law-6
      revisit — reads retain, deaths release, the array-rep
      fill's per-cell retain, the eq operand rows; RED probes
      live at every seat: binds leak, params leak, overwrites
      leak, self's projections over-free bare rc lanes, the rep
      fill serves N cells from one +1) and the WALKER family
      ([]Enum elem-walker root — slice_walker_of's own deferral
      comment; []Tuple cells carry no walker id; struct
      tuple-fields set no walker flag).]
      [THE INLINE-AGGREGATE CONVERSION LANDED (session 118's part
      2, 2026-11-03) — the spec's law-6 revisit whole on BOTH
      roads: a tuple/array VALUE owns +1 per managed element.
      THE READS retain (path, field, index) and THE PROJECTION IS
      A SELECT — the projected element's +1 passes to the consumer
      bare, the row's other counts die at the selection (the law
      the first cut's double-retain find taught: the receiver read
      owns the whole row, so the projection's own old per-element
      retain would put two +1s on one object with one release —
      self's fast-path projections also needed the select hoisted
      above both paths or `return t.1` leaked the read's +1 on
      t.0). THE DEATHS release (scope ends + param deaths through
      the widened scope tracking, overwrites, discards, scrutinee
      parks through the widened KeepEnt, eq operand rows through
      the operand-park law, the struct field-store's old row, the
      slice-cell stores' memory walk); the array-rep fill retains
      per cell past the first. THE CAPTURE SEATS healed with it:
      self's cap_read/cap_widths/cap_store had NO tuple arm (the
      one-lane fallthrough misread every element past lane 0 — a
      SCALAR tuple captured read 0 against boot's 6, pre-existing)
      and boot's tuple copy-in copied BARE against the enum arm's
      own retain law (a latent dangle for escaping closures) —
      both roads now lane-by-lane with the read and the copy-in
      owning their counts. THE SEAT GUARD: ty_agg_managed —
      non-managed aggregates emit nothing anywhere (the byte law;
      every suite row and battery pin held untouched). ACCEPT-
      ANCE: tuple_agg_release_test (let-copy, eq, scrutinee,
      param+return, discard) + tuple_agg_witness_test (field
      store, slice-cell overwrite + block death, closure capture)
      GREEN both roads byte-convergent; the floor battery's row
      pins the self road (73952/66672); the gate GREEN whole
      (selftest 2277/0, suite 470/470, 258 validated binaries);
      seed.wasm and seed.self both HOLD; vtag 15308561656378966541
      + the capture re-keys; fmt canonical. THE WALKER FAMILY
      stays the registered open half: the struct walker's
      tuple/array fields (layout_of's flag + walk_acts_for), the
      []Tuple cells (slice_walker_of returns 0), and the []Enum
      elem-walker root (the json tree-scale corruption).]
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
