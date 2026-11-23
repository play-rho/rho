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
- [x] **W.0.4.0h (0.4.0, RELEASE-BLOCKING DECISION) — THE VALUE/VIEW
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
      [the evidence arc's CUT 1 record moved VERBATIM to
      [`2026-11-13--11-20-w040-open-rows-landed-records.md`](../status-log/2026-11-13--11-20-w040-open-rows-landed-records.md)
      at the 2026-11-20 soft-cap cut.]
      **W.0.4.0h CLOSED 2026-11-21** — the decision table was
      EXECUTED 2026-11-14 (every compatibility-sensitive row an
      explicit ACCEPT/REJECT/RETAIN; the one ACCEPT — the Map
      key SNAPSHOT — landed with its migration audit), and the
      last open acceptance cell — row 7's executable C-ownership/
      callback-retention example — closed with D2d cut 3's
      callback seat (`tests/ir/native149.rho`: libc qsort calls
      back into the rho comparator on the mac road and both ELF
      roads; the code pointer's retention is the documented
      lawful half, the data pointer's the documented unsafe
      window — interop.md's Runtime-and-ownership rows). Rows
      1-6/8/9 ride the vm_* evidence suite and the weak/shared/
      threads suites; row 10's corpus audit is executed in the
      RFC. After the tag, no row reopens as an ordinary
      incompatible update.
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
- [x] **D2 (0.4.0, RELEASE-BLOCKING) — `#[repr(C)]` + THE NATIVE C LANE**: §31's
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
      still resolves); the post-cut landed tail — D2b cut 10
      (the unsigned rebase row) + cut 11 (multiple containers),
      D2d cuts 1-2, D2c cut 4 — moved VERBATIM to
      [`2026-11-13--11-20-w040-open-rows-landed-records.md`](../status-log/2026-11-13--11-20-w040-open-rows-landed-records.md)
      at the 2026-11-20 soft-cap cut (ids and pins untouched).
      CLOSED WHOLE 2026-11-21 (session 181): the lane's last
      registered tail — the design doc's item-6 SANITIZER ROW —
      landed as the dylib smoke's leg 9 (both standing consumers
      re-compiled under ASan+UBSan, run against the same
      artifacts) and the row's first flight EXPOSED AND HEALED a
      real ABI defect: the dylib thunk parked x27/x30 alone
      while the kernel bodies burn x19-x28 (the exec roads'
      callee-saved base law) — any host that keeps callee-saved
      state across a rho callback was silently corrupted (an
      ASan host's qsort read zeros; a %p variadic call crashed
      inside libSystem; the C harness measured the clobber with
      no sanitizer at all). The thunk now parks the complete
      AAPCS64 callee-saved set (x19-x28, x30 beside xzr,
      d8-d15; rows 44 -> 116 bytes) on BOTH arm64 dylib roads
      (mac + the ELF .so lane) — the full record and the bisect
      ladder live in
      [`../design/interoperability.md`](../design/interoperability.md)'s
      D2f cut 3. Witnesses: both smokes whole (the mac 9-leg
      dylib smoke + the docker dlnx smoke, both ELF roads),
      battery_macho_dylib 10/10, the register harness clean,
      the seed canary byte-identical, fmt fixpoint. THE AMD64
      TWIN, CLOSED at the G6 release cut: its register harness
      (the dlnx smoke's own leg — the C consumer pinning the
      SysV integer callee-saved file around an allocator
      ride) answered NO and exposed THREE latent defects on
      the amd64 .so road — the writer's cell patches stamped
      the head's disp32 AT the lea opcode and missed the coff
      base (the load-time road green by accident), the dlinit
      returned before the statics/walker fills (the window's
      table zero, the first RC-drop at call *0), and the pure
      tail-jump thunk burned the callee-saved file (rbx came
      back a window pointer). All three healed in the same
      row: the patch seats lawed (the head marker seats the
      insn base, the P markers the field), the dlinit split
      head/tail with the fills running INSIDE the initializer
      (the arm64 head's own law), and the thunk parks the
      integer file around a call through (rows 23 -> 46
      bytes). Witnesses: the harness clean (regs ok), the full
      dlnx smoke green on both ELF roads with the new leg,
      battery_elf_dyn 18/18 (the re-seated pins),
      battery_native 36/36 (the exec byte law), fmt fixpoint.

## Wave E — the native close (boot untouched by design; the wasm road is the oracle)

- [x] **E1 (0.4.0) — THE native91 REMAINDER**: time.now /
      rand.seed_from_os / wasi fd_stat·fd_size·poll_read /
      fs metadata·rename·remove·seek·tell / read_dir on BOTH
      linux roads — every cell the reach map refuses today,
      following the argv/environ/read_dir pattern the 0.3.x cuts
      already proved (native105/106/113/114 and their gate
      legs). Acceptance: each seat's E2E fixture + leg; the
      reach map cell flips in the same commit.
      [E1's landed records — the linux seats' cuts 1-5 + the R9
      source law + the row's closure — moved VERBATIM to
      [`2026-11-13--11-20-w040-open-rows-landed-records.md`](../status-log/2026-11-13--11-20-w040-open-rows-landed-records.md)
      at the 2026-11-20 soft-cap cut.]
- [x] **D2-LNX (0.4.0, RELEASE-BLOCKING) — THE PENDING LINUX
      BOX, registered docs-first (2026-11-20, session 173's
      seventh wind)**: the ELF twins of the D2b/D2c machinery —
      the C lane on the linux roads. THE SURVEY: the ELF writer
      today emits a minimal static image (ehdr + phdr + code +
      the bss PT_LOAD; NO sections, NO dynamic table), so the
      whole dynamic family is new work: PT_DYNAMIC, .dynsym/
      .dynstr, the JUMP_SLOT relocations (.rela.plt), the PLT
      stubs + the GOT, DT_NEEDED binding against libc, and the
      DT_SYMTAB/DT_STRTAB/DT_PLTGOT tags the loader walks. THE
      CUT LADDER (the mac lane's own order): (1) THE FIRST
      IMPORTS — extern "C" on the linux roads calling libc
      strlen through the absolute-form PLT (the dynsym entry,
      the JUMP_SLOT rela, the -4 GOT-initial lazy stub, the
      PT_DYNAMIC table; the E2E under docker against alpine's
      libc.so.6); (2) THE DLSYM SEAT — dlopen/dlsym/dlclose
      through the dynamic loader's own exports (the linux twin
      of the mac dylib row); (3) THE DYLIB ARTIFACT — emitting
      a .so (the export side: dynsym exports, DT_SONAME, the
      transitive DT_NEEDED); (4) THE STATIC LINK on ELF — the
      ar container's ELF-object twin (the mac reader already
      parses Mach-O objects; the ELF reloc rows R_X86_64_64/
      PC32/PLT32 join the relocation engine's table); (5) the
      generated header + the varargs tail. THE LAWS THE MAC
      LANE ALREADY SEATS carry over (the C selector, the
      scalar class, the no-panic-across-C law); the ELF roads'
      own RAW-SYSCALL CORE stays untouched — the C lane rides
      the dynamic loader beside it, never replacing it.
      [D2-LNX CUT 1'S FIRST FLIGHT, UNLANDED — the findings
      map for the next session (2026-11-20 ~02:00, reverted
      clean at the timebox per the no-leftovers law; every
      piece below was BUILT and OBSERVED, none landed): the
      isel door's ffi arm + the amd64 fixups-scan stub
      emission (THE SCAN LAW: amd64 rel32 notes ride the
      FIXUPS list, not br_labels) + the arm64 stub-table gate
      widened + the elf dynamic family (the dyn blob builder +
      the PT_LOAD/PT_INTERP/PT_DYNAMIC trio + the JUMP_SLOT
      relas + the stub patches) all COMPILED and produced a
      real dynamic ELF (readelf clean: the RW dyn PT_LOAD at
      0x4600000, DT_STRTAB/SYMTAB/JMPREL/PLTGOT/BIND_NOW
      whole); musl's loader still dies at a NULL deref before
      any library open. THE LAWS the flights pinned: THE
      FIXUPS-SCAN LAW (above); THE DYN-PT_LOAD LAW (a
      PT_DYNAMIC outside every PT_LOAD is unreadable — the
      blob needs its own RW PT_LOAD); THE GOT-ALIGNMENT LAW
      (PLTGOT and every slot 8-aligned — the rela block pads);
      THE SONAME LAW (alpine's libc IS musl — "libc.so.6"
      does not exist there; the loader's failed lookup dies
      at NULL before any message; the DT_NEEDED must name
      "libc.musl-{x86_64,aarch64}.so.1" — which matches the
      ALREADY-LOADED interp, musl's ld being libc itself);
      THE HASH LAW (musl walks DT_HASH/DT_GNU_HASH in every
      dso — a hashless dynsym is the NULL-deref class; the
      single-chain form nbucket=1 was built but the crash
      persisted — the NEXT probes: the hash CONTENTS'
      correctness against musl's walk, and the PT_PHDR/auxv
      channel — the loader may read the phdrs from a seat we
      do not set). The register's estimate stands: cut 1 is
      one focused session with this map.]
      [D2-LNX CUT 1 LANDED (2026-11-20, session 174) — THE FIRST
      IMPORTS: extern "C" calls libc on BOTH ELF roads through
      musl's loader. THE PROBE LADDER FIRST (the crash root
      pinned before any compiler code): a hand-built minimal
      dynamic ELF under docker alpine answered the map's open
      probes — the hashless image IS the NULL-deref class
      (rc=139; musl resolves every JMPREL through the global
      scope STARTING at the exe itself, so THE HASH LAW is the
      EXE'S OWN table: nbucket=1, nchain=1+next, every bucket/
      chain word 0 — the import-only truth), a PT_DYNAMIC
      outside every PT_LOAD segfaults (rc=139, THE DYN-PT_LOAD
      LAW), DT_NEEDED "libc.so.6" survives musl's shortname
      fallback (rc=5 — the fallback masks the miss, never rely
      on it; the emitted name is the exact soname
      libc.musl-{x86_64,aarch64}.so.1), and an unaligned PLTGOT
      loads on x86 but the arm64 road catches it live (see
      below). THE IMPLEMENTATION: the isel doors widened (the
      arm64 call door + note_call route ffi names to the module
      stub on every road; the amd64 door + the E8 emission name
      stub_<sym> — THE FIXUPS-SCAN LAW: the amd64 tail's stub
      table reads the fixups list, not br_labels, emitting the
      6-byte jmp [rip+rel32] with a pre-zeroed disp); the arm64
      tail's 12-byte stub table ungated from mac (an
      extern-free module keeps its bytes whole — the pad rides
      the non-empty table alone, v6's 1007 pin the catch);
      data_ptr's mint widened to every native road — THE LINUX
      I32 FICTION LAW (model.rho's own law: the bss window under
      2GiB makes the lane-0 carrier lossless; the 32-bit arg
      moves zero-extend at the C ABI seats). THE WRITER:
      elf_road routes (an ffi_stub-carrying build → the dynamic
      family, the plain road → the historical static bytes;
      the debug road refuses by name, a later row), elf_dynamic
      builds the dyn blob (dynsym/dynstr/hash/rela.plt/got.plt/
      dynamic at DYN_BASE 0x4600000 — the bss window's own top)
      with PT_INTERP + PT_DYNAMIC + the RW dyn PT_LOAD, BIND_NOW
      (no lazy stub table — deterministic), and patches the
      stubs against their GOT slots (the macho pair law's own
      ADRP/LDR math; the amd64 rel32 disp). FLIGHT FINDS: THE
      ISA JUMP_SLOT LAW (1026 not 7 on aarch64 — musl refuses
      the x86 number by name), THE GOT-ALIGNMENT LAW'S LIVE
      CATCH (the rela block's missing pad left the slots
      4-mod-8; the LDR's imm12 truncated 268>>3 and the stub
      read four bytes off its slot — the arm64 E2E segfaulted
      with x16 holding code bytes; the rela block pads now, the
      law's own comment seated at the pad). E2E: native140 —
      getpid/abs/strlen (the pointer mint through data_ptr, the
      explicit C string) on BOTH ELF roads under docker
      alpine, "pid ok" rc=0, deterministic over two builds.
      Witnesses: battery_elf_dyn 3/3 (the shape laws — the
      phdr trio, the soname, PLTGOT 8-aligned, the rela rows'
      ISA number and slot order, the hash table's shape, GOT[0]
      = &_DYNAMIC, the amd64 stub-patch law, the wasm refusal,
      the debug refusal), battery_macho_dylib's D2b row
      re-pinned (both ELF roads build green now), v6 35/35,
      battery_native 36/36, the canary byte-identical, the
      smoke's new dlnx legs (tools/native_smoke_dlnx.sh, both
      roads under docker).]
      [D2-LNX CUT 2 LANDED (2026-11-20, session 174's second
      wind) — THE DLSYM SEAT: the dynamic loader's OWN exports
      cross as imports — dlopen/dlsym/dlclose through the same
      PLT/JUMP_SLOT machinery (the loader is part of
      libc.musl-*.so.1, so the imports resolve against the
      already-loaded interp; the SONAME stays ONE). THE HANDLE
      LAW: the void* handle rides as the opaque u64 word it is
      (a full 64-bit seat — musl's malloc'd handles sit in the
      mmap region far past the 2GiB i32 fiction's reach, so no
      lane ever truncates it); the names cross as explicit C
      strings through the data_ptr mint. E2E: native141 —
      dlopen(interp, RTLD_LAZY) non-NULL, dlsym("strlen")
      non-NULL, dlclose 0, "dlsym ok" rc=0 on BOTH ELF roads
      under docker (the library is the interp itself, deduped
      by dev/ino — the loader's own table answering; the
      ARTIFACT side, rho's emitted .so + a consumer calling a
      dlsym'd fn, rides cut 3). Witnesses: battery_elf_dyn 4/4
      (the cut-2 row: the shape walk whole + PLTRELSZ's three
      rows + determinism), the smoke's dlnx legs (n141 both
      roads).]
      [D2-LNX CUT 3 LANDED (2026-11-20, session 174's third
      wind) — THE .so ARTIFACT (arm64-linux): rho fns exported
      as C symbols, the linux twin of the mac dylib road. THE
      PROBE LADDER first (the hand-built .so + a clean two-import
      consumer under docker): THE EXPORT HASH LAW (an exporting
      dso's DT_HASH FINDS its symbols — the canonical 17-bucket
      build, never the import-only all-zero table), THE SCOPE
      LAW (the interp is not implicitly in the consumer's global
      scope — the exe's DT_NEEDED names libc explicitly; the
      load-time binding row rides cut 3b), THE PAGE-CONGRUENCE
      LAW for .so segments (p_offset = p_vaddr mod 4096), and
      DT_SONAME dedup. THE IMPLEMENTATION: THE LINUX DYLIB
      WINDOW LAW — the .so's initializer (DT_INIT, the module
      head) stands THE SAME fixed window an exec's kernel
      PT_LOAD would (mn_window_establish_fixed_linux: MAP_FIXED
      at 0x600000, 4GiB+64MiB — the module body's every absolute
      seat, the statics and the pool copy, rides unmodified; the
      mac road keeps its own align-4GiB establish); the head's
      pool copy + the tail's pool bytes UN-GATED from mac (an
      empty vpool keeps every road byte-identical); the driver's
      .so branch on the arm64-linux lane (the dlinit module
      build with thunks + the road-agnostic dylib_thunk_band +
      elf_so_w). THE WRITER: elf_so_w — ET_DYN, three phdrs (RX
      + RW + DYNAMIC), the cell at the RW page's first 8 bytes
      (the head's str-pair and every thunk's ldr-pair patched
      against it, the coff-offset law the flight caught — the
      first draft wrote the raw module offset and clobbered the
      RX phdr's own words), dynsym rows DEFINED shndx-1 st_value
      = the thunk vaddr, DT_SONAME = the artifact's BASENAME
      (never a path — the loader dedups by that name), and the
      CLI verb --target=native-linux-dylib over --export rows.
      THE LITERAL-BOUND INTERPRETER FIND (the battery debug's
      own catch): a `while i < 13` LITERAL bound under a
      mut-index string loop panics "index out of bounds" in
      boot's interpreter where the len()-bound form runs — the
      writer's scan rides the len-bound form; the defect is
      REGISTERED for the two-compiler audit (self's behavior
      untested). E2E: native142 (the artifact: rho_add/
      rho_scale as C symbols) + native143 (the dlopen seat
      against it — musl maps the image, runs DT_INIT, the
      export hash answers dlsym for every row), "so ok" rc=0
      under docker arm64. Witnesses: battery_elf_dyn 5/5 (the
      cut-3 row: ET_DYN + the phdr trio + the soname + DT_INIT +
      THE EXPORT HASH WALK proving both names reachable +
      determinism + the amd64/no-export refusals), the smoke's
      dlnx legs (the artifact build + the CLI's rc-2 usage row +
      the consumer E2E), v6 35/35, battery_macho_dylib 6/6,
      battery_macho 31/31, the canary byte-identical. OPEN in
      cut 3's tail: the amd64 thunk family, the load-time
      --dylib binding (the consumer's DT_NEEDED rows), the
      generated header — cut 3b.]
      [D2-LNX CUT 3B LANDED WHOLE (2026-11-20, session 175's
      second wind) — THE LOAD-TIME BINDING: musl resolves the
      consumer's extern "C" imports against the .so's export
      hash before entry, and the CALLS CROSS — 'bind ok' rc=0
      under docker arm64 (native144, the row's own witness, now
      green). THE LOAD-TIME INIT LAW (the five-probe ladder:
      hand-built INIT_ARRAY/DT_INIT pairs, a gcc-built ctor lib
      green under a gcc consumer, the same lib DEAD under a
      raw-entry exe, libc merely NEEDED, the exe's own
      INIT_ARRAY): musl runs NO constructors at load — neither
      the exe's own nor any dependency's — unless the
      application enters through libc's __libc_start_main (the
      crt1 road); a raw-syscall exe NEVER triggers the ctor
      channel. THE LAZY-INIT SEAT (the cure): every export
      thunk checks the cell and self-initializes on first entry
      — the cold lane bl's the module head (offset 0, the
      dlinit initializer, idempotent by its own mincore probe),
      reloads the cell, and takes the fast lane; the band grew
      to 44 bytes/export with TWO adrp patch seats (P at +4, Q
      at +32 — three marker rows per export ride the syms
      channel: entry, p, q). THE INIT'S OWN ABI: the
      initializer parks/restores the C argument registers
      (x0-x7 + d0-d7, eight stp/ldp pairs, assembler-pinned)
      around its syscall body — the cold lane calls it
      MID-CALL and the export's arguments must arrive whole
      (the flight's catch: rho_scale answered 0, rho_add
      INT_MIN before the park). THE ST_VALUE LAW (a latent
      defect the call-proof exposed): the C symbol is the
      thunk's TRUE entry (the stp) — never the adrp seat at
      +4 (a symbol that skips the park unbalances the caller's
      frame at the epilogue's ldp; no E2E had ever CALLED an
      export before this row — dlsym non-NULL was the whole
      proof). THE X0 RESET + THE LENGTH NIBBLE in
      mn_window_establish_fixed_linux's absent path (never
      flight-proven before — every consumer reserved the
      window with its own kernel PT_LOAD, so mincore always
      answered present): the mmap inherits mincore's -ENOMEM
      as its address hint without the reset, and the window
      length rode one nibble wide (5GiB, not the law's
      4GiB+64MiB). THE WINFAIL TAIL'S LINUX SEAT: exit rides
      x8=93 on the linux road — the tail was mac-shaped (x16
      + the 0x2000000 class), THE ARM64 SYSCALL REGISTER LAW
      repaid at a second seat. THE LOAD-TIME WINDOW
      RESERVATION: a --dylib-carrying exec seats the 64MiB
      window bss — else the .so's window mmap BLASTS the
      exec's own RW dyn segment at 0x4600000 (the flight's
      PC=0 catch: the second call's GOT slot read zero, the
      core dump's PRSTATUS named it). Witnesses: battery_elf_dyn
      7/7 (the new cut-3b row: the st_value bytes, the cbz,
      the back-branch, the reservation phdr), battery_macho_dylib
      6/6 (the 3-family markers, two-per-export patch seats, the
      re-pinned symtab counts), battery_macho 31/31, the dlnx
      smoke's new n144 leg (the load-time E2E), the exec-road
      regression (native140 'pid ok'), the fmt fixpoint clean,
      the embedded-wasm canary 879390e6 -> 64e421e2 (lawful
      relocation). OPEN in cut 3b's tail: the amd64 thunk
      family + the generated header (the registered later
      rows); the mac dylib E2E legs re-fly at the standing
      smoke (the band is road-agnostic; the mac battery is
      green).]
      [THE LITERAL-BOUND AUDIT RAN (2026-11-20, session 175):
      the registered interpreter find did NOT reproduce in the
      standing tree — the probes covered the plain shape (a
      25-char literal-bound mut-index string loop, byte-sum
      pinned), the battery shape (a `rho test` block form), and
      NUL-embedded binary content (a 1MB file read whole, the
      literal-bound window vs the for-range control, byte-equal)
      — and on every probe the literal-bound and len()-bound
      forms AGREE on boot's interpreter (the registered road)
      and on self's. The family's boundary laws are now pinned
      as tests/lang/literal_bound_while_test.rho: the
      literal/len agreement sums, a string counts its bytes
      PAST an embedded NUL (byte-true indexing, never C-string
      semantics — the .so-as-string family's own load), the
      bounded NUL-walk with the bound BEFORE the index read
      never traps, and the UNBOUNDED walk runs its index to len
      and panics there (exit 101, the slice OOB family's
      defined panic). METHOD NOTE for the next two-compiler
      audit: `rho-self run` answers the NATIVE lane first on a
      live host row — an io-carrying program on the mac host
      meets the E1 raw-svc wall ("open failed") before the VM
      lane is reached, so io-shaped audits must either force a
      refusal into the native build or read through the test
      verb's runner. The row closes as unreproducible-in-tree
      with the pin standing guard; the writer's scan keeps the
      len-bound form (idiomatic, and the guard's own control).]
      [D2-LNX CUT 4 LANDED WHOLE (2026-11-21, session 175's
      seventh wind + 176) — THE STATIC LINK ON ELF: 4a the ELF
      object reader (sections, symtab, the R_X86_64_64/PC32/
      PLT32 + AArch64 ABS/CALL26 rows — battery 4a's synthetic
      bytes + the refusal rows); 4b THE ELF-TO-MACH
      NORMALIZATION — one static engine, two object formats
      (the ELF member re-encodes onto the MachObj shape; the
      mac reader's select/place/patch walk serves both); 4c
      THE STATIC MERGE E2E — the archive answers a build-
      prebound call, exit 62 under docker arm64 (the smoke's
      n147 leg). Witnesses: battery_elf_dyn's 4a/4b/4c rows,
      the dlnx smoke leg, the exec road's --static refusal-by-
      name rows (the silent-drop hole seated).]
      [D2-LNX CUT 5 LANDED WHOLE (2026-11-21, session 176) —
      THE C VARIADIC TAIL: the extern "C" annotation's LAST
      parameter `...` (one named parameter before it, the C
      lane alone — every other fn-type seat refuses by name in
      BOTH compilers); the call's extras cross as C scalars by
      the same whitelist and ride the PLATFORM's own variadic
      classification — aarch64-linux the PCS's unified classes
      (the call path's ordinary seating, nothing new), x86-64
      the SysV seats with AL = the count of vector registers
      used (THE AL LAW, mov al,imm8 immediately before the
      call); the mac road refuses the tail BY NAME (Darwin's
      PCS stacks the variadic args — the clang probe — its own
      later row); the wasm road refuses the extern "C" DECL
      even uncalled (the decl-level door — a boot/self
      divergence the coverage sweep healed). Witnesses:
      battery_elf_dyn 11/11 (the AL bytes, the d0 seat, the
      refusals, determinism), the smoke's n148 legs BOTH ELF
      roads ('ints 41 1 84' + 'mix 7 2.500000 tail' + rc=0
      under docker, fflush(0) the deterministic stdout tail —
      the raw-exit road never runs libc's atexit flush), the
      mac refusal grep; battery_native_v7's dlinit re-pin
      repaid with it.]
      **D2-LNX CLOSED 2026-11-21** — the registered ladder (1
      the first imports, 2 the dlsym seat, 3/3b the .so
      artifact + the load-time binding, 4 the static link,
      5 the header + the varargs tail) is WHOLE; the row's
      records ride the brackets above until the next soft-cap
      cut. D2's own remaining surface (the mac variadic row,
      D2e/D2f) lives under the D2 row.
- [x] **E2 (0.4.0) — NATIVE THREADS + THE SYNCHRONIZATION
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
      [E2's landed records — the native cuts 1-5, the wasm
      tombstone port, the futex seats, the linux window's cuts
      6a/6b/7/8/9 — moved VERBATIM to
      [`2026-11-13--11-20-w040-open-rows-landed-records.md`](../status-log/2026-11-13--11-20-w040-open-rows-landed-records.md)
      at the 2026-11-20 soft-cap cut.]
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
- [ ] **G6 (0.4.0) — THE RELEASE CUT**: HELD 2026-11-23 on the
      ring child's death — the evidence line whole and final,
      the cut itself re-armed. What stands: RELEASE.md 0.4.0
      whole (committed), gate #4 GREEN WHOLE on the
      post-fixpoint tree (2026-11-22 13:12:57→13:52:35, 39m38s
      — the flight after 886aeb2 healed the tier-B fmt drift
      the gate's own leg 4 caught in #3), and the superdiff
      final on its registered expectation (640 pass / 5
      registered-red / 19 harness skips — the deferred five's
      refusal parity, the 0.4.x follow-up's own class; the
      pipelines heal visible as the +1 pass against 182b's
      639). What died: the ring child's flight
      (RHO_RING2_CAP=46800, relaunched 13:52:44) — the cap's
      alarm killed only the sh wrapper at 02:52:44 (the
      wrapper runs the interpreter as a child, not an exec),
      the interpreter flew on as the orphan the contingency
      names and hit its wasm fuel ceiling at 03:19: 2^44
      instructions exhausted mid-lower at the last module
      (isel_emit_arm64, 1815 fns in), NO artifact — the fuel
      ceiling, not the time cap, is the binding constraint at
      this tree size. The contingency's own orphan-dies branch
      executes: the release holds whole (no dist cut, no
      plugins re-mint, no tag), the deferred five proceed as
      0.4.x-dev commits (their landing re-registers the
      superdiff expectation 647/0/19 — the two
      companion fixtures ride the count), and the ring relaunches
      with the fuel heal — leg 2's RHO_FUEL rides
      RHO_RING2_FUEL (2^46 at the relaunch, 4x headroom over
      the measured death), the dead flight's ck cache rides
      warm (its 21-minute check phase skips) — before the
      window end; the release commit + the annotated tag v0.4.0
      land on its park, the 0.3.0 style, the release commit
      checking the tail-zero list below, every cell.
      [G6's own superdiff leg flew 2026-11-21 (session 182b)
      and earned its seat: the threads family's harness gap
      lawed structurally (a both-roads refusal with the named
      threads diag skips with the counter — the plain profile's
      D19 law, the rows ride the threads-profile channels); a
      REAL correctness defect healed in the same arc — the
      prelude's B2 method rows (Option.map/Result.map) polluted
      the lowerer's free-call lane as same-arity generics and
      refused what boot builds (the pipelines row; the heal:
      the candidate-dedup law + the method-row filter, E2E
      identical both roads); and FIVE diag-wording parity rows
      DEFERRED by the register's own rule — bounds_dispatch_miss,
      ffi_c_managed, ffi_c_payload_enum, map_key_clone_bound,
      match_close_comma: every one refuses on BOTH roads (the
      safety property holds; the drift is the diag text or the
      refusal order — session 140's registered family), the
      class owns the 0.4.x follow-up, and the release's
      evidence claim narrows to the refusal parity.]
      THE FIVE LANDED 2026-11-23 (W.0.4x.diag5, five commits,
      every fix self-side alone — no boot C edit): the tvar
      method-miss leads with boot's generic row; the driver's
      decl-level wasm scan rides BEHIND check_all (boot's own
      order, the seat check first, the selector row second —
      the elfdyn native148 row gaining the dual-accept the
      native115/native140 rows carry); the bounds verify at the
      instantiation (instantiate_with consults the fn's own
      gparams AND the owner decl's — boot's mfn graft shape —
      with boot's exact named tail, closing the unused-bound
      acceptance hole, the companion generic_bound_ord_test +
      the positive map_struct_key_test riding); and the block's
      close expect speaks behind a failed statement at a stray
      ',' (the two-row string, battery_stmt's exact-eq pin).
      The superdiff expectation re-registers 647/0/19 at the
      arc's close (the five healed rows + the two companion
      fixtures), 650/0/19 FINAL after the coverage tail's three
      later fixtures (re-confirmed on the committed tree) — the
      release's evidence claim rides the full parity again.
      THE ARC'S OWN AUDIT registered the NEXT row (2026-11-23,
      post-relaunch, found through the staged mirror — a
      generic's tvar that does NOT carry the callee's bound:
      `fn bad[T: Clone](k: T) { m.put(k, v); }` refuses in
      boot ("'T' does not satisfy 'Eq' (required by the bound
      on 'K')") but self ACCEPTS — satisfies()'s `_` arm
      blanket-accepts tvars; the carried consult in bounds_ok
      handles the carrying side, the non-carrying side never
      refuses. THE SWEEP MAPPED THE HOLE WHOLE: the same
      `_`-arm acceptance answers for the UNIT key ("'unit'
      does not satisfy 'Eq'" in boot, an artifact in self)
      and the DYN key ("'dyn Debug' does not satisfy 'Eq'"
      in boot, an artifact in self); the WEAK key refuses on
      both roads but the rows drift (boot's named
      satisfies row at check vs self's lower-phase layout
      refusal — the wording class). The heal (satisfies'
      Var/Unit/Dyn arms refuse, the carried consult stays
      the acceptance path) + the fixtures ride the NEXT
      libs/ window — the ring's flight freezes the compiler
      tree, and a red superdiff row must not ride the
      release tree; the defect is PRE-EXISTING (the free-fn
      lanes' consult had it before the arc), unpinned, and
      unpinned is why the stock count stays green.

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
