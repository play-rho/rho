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
      [D2b CUT 1 LANDED (2026-11-14, session 160) — THE MAC C
      LANE'S FIRST IMPORTS: the "C" first-segment selector is law
      (spec.md §1.6's amendment + syntax §4.3's reserved value;
      the seats narrow to the scalar class — integers, floats,
      bool, usize, ptr[T], a payload-free enum; managed seats
      refuse by name, the ptr value mint rides D2a's
      buffer-representation row). The self road's mac isel routes
      an ext:C call through a module stub (the precheck's extern
      arm, the bl's stub label, the tail's 4-aligned 12-byte
      stub table), and the Mach-O writer pairs each stub with a
      dyld-bound GOT slot: the __DATA page, LC_LOAD_DYLIB
      (libSystem, ordinal 1), the classical LC_DYLD_INFO_ONLY
      bind stream (the _-prefixed C symbol — dyld's first
      "Symbol not found: getpid" taught the leading underscore),
      an undefined-symbol nlist row per import (ordinal 1 in
      n_desc), MH_NOUNDEFS cleared, the writer-side ADRP+LDR
      patch against the final vm seats, and the file_end/DWARF
      pads riding the shifted linkedit base — the extern-free
      image stays BYTE-IDENTICAL (battery_macho 31→32 with the
      four-road row: mac builds deterministic, wasm and BOTH ELF
      lanes refuse by name). E2E: getpid (zero-arg) and abs
      (the x0 scalar seat) through libSystem — pid>0, abs=7,
      codesign --verify clean (tests/ir/native115.rho + the
      smoke's mac leg; the wasm refusal rides the must-fail
      expect). FLIGHT FINDS, healed in the landing: the stub
      table must 4-ALIGN (arm64's own law — the rt band's tail
      left the buffer at any byte and the first exec trapped
      EXC_BAD_INSTRUCTION inside the pool), ncmds grows by THREE
      (the __DATA segment counts — a +2 count dropped
      LC_CODE_SIGNATURE off the command stream and the kernel
      SIGKILLed an unsigned image), and LC_DYLD_INFO_ONLY is
      0x80000022 (the first flight's 0x80000002 was an unknown
      command). OPEN in D2b: the C-compiled helper dylib, static
      linking, the linux rows.]
      [D2b CUT 2 LANDED (same session) — THE POINTER SEATS:
      intrinsics.native.data_ptr(buf) -> ptr[E] (type-system
      §19.2's ONE NON-FACT ENTRY — the facts' `id >= 56` catch
      narrowed to its own family, 56-58, and data_ptr rides id
      61 past the futex pair's 59/60): the buffer pair's data
      lane read in slice_ptr's own shape, the mac widening
      flipping its carriers to the 64-bit lane — the stub's x0
      arg rides the full pointer. THE ROAD LAW: the mac road
      alone lowers it (road 3); the wasm roads refuse through
      the facts table's own split, the other native roads refuse
      at lowering by name — never a truncated pointer; the whole
      family rides the unsafe window. E2E: strlen over an
      explicit NUL-terminated buffer (native115's third row —
      len 9 through libSystem). Boot reserves the name in its
      closed native set (the §19.2 mirror). The battery's
      four-road row widened to the refusal FAMILY (the wasm road
      may fire the facts split before the selector's own gen
      refusal; the ELF roads meet the mint's lower refusal
      before the isel's call refusal). Witnesses: suites 659/659,
      battery_macho 32/32 (the row green with three externs),
      battery_native 36/36, typarity 228/228, canaries
      byte-stable, fmt fixpoint, INC_VTAG re-keyed
      (1287172222322816440).]
      [D2b CUT 3 LANDED (same session) — THE C-COMPILED HELPER
      DYLIB: the --dylib=<path> build flag (repeatable, flag
      order; each path a declared build input under the
      reproducible contract — spec §1.6's library-rows law), the
      compiler's OWN export-trie reader
      (backends/native/exports.rho — the trie walk is dyld's own
      edge shape: a NUL-terminated match string then a uleb
      child offset, TRIE-RELATIVE), and the writer's per-symbol
      ordinals: one LC_LOAD_DYLIB per row (libSystem LAST, the
      implicit fallback), the bind stream and the
      undefined-symbol n_desc ordinals per symbol. The selfcli
      threads DYLIB: lines; a dylib-carrying build rides the
      SEQUENTIAL road (the fork road's flag threading is its own
      cut; the byte law holds). E2E: rho_helper_add/scale
      through a clang-compiled dylib beside libSystem's getpid
      (tests/ir/native116.rho + native116_helper.c; the smoke's
      leg compiles the helper live) — 'helper ok'. The battery
      pins the reader and the ordinal law on a SYNTHETIC dylib
      (a hand-written trie — no toolchain dependency).]
      [D2b CUT 4 LANDED (2026-11-16, session 168) — THE
      STATIC-LINK READER, cut one of the static lane's three:
      the compiler reads what the host toolchain archives. THREE
      SHAPES, one file (backends/native/archive.rho — pure,
      additive; no emission change rides here): the BSD ar
      CONTAINER (`!<arch>\n`, 60-byte member headers, `#1/<n>`
      long names with the prefix INSIDE the size field, even-pad
      0x0A, the ragged-tail refusal; GNU `/`-stub names refuse
      by name — the mac lane reads the BSD flavor), the RANLIB
      table (the __.SYMDEF family: u32 ran-bytes, {strx,
      member-header-offset} entries — 8 bytes in the u32 flavor,
      16 in __.SYMDEF_64 — u32 string-table bytes, then the
      NUL-separated names; SORTED and plain differ in order
      alone), and the Mach-O OBJECT (MH_OBJECT_64: the anonymous
      LC_SEGMENT_64's section table with 64-bit addr/size and
      fileoff/filesize, the nlist_64 rows, the per-section
      relocation tables — the arm64 info word's five fields:
      type/extern/length/pcrel/symbolnum, the extern symnum
      validated against the table, the scattered flavor refused
      by name). FLIGHT FINDS, both format laws the live probe
      taught: the SYMDEF SORTED layout pinned against this
      host's ar (probe-first, then the battery), and THE
      FIXED-SIZE NAME LAW — a section's sectname may fill all
      16 bytes with no NUL ("__compact_unwind" is exactly 16;
      the first cstr-based reader refused the real s1.o whole).
      WITNESSES: the battery's synthetic archive
      (battery_macho_static.rho — the static lane's own battery,
      split from the dylib file at the file-size law's approach
      warning, 1,605 → 879 + 734; hand-written bytes pin the
      members/table/objects/BRANCH26-extern row and nine named
      refusals) and the LIVE leg (the smoke compiles two C
      sources + ar archives them; zz_static_probe.rho walks the
      REAL archive — members, both objects' symbols, the ranlib
      rows; tests/ir/native129_stat1/2.c). The self canary
      UNCHANGED (the additive module never enters seed.rho's
      emission). OPEN in D2b: static linking's writer cuts —
      member selection, section placement, relocation
      application, the prebound GOT — then the linux rows (the
      pending linux box).]
      [D2b CUT 5 LANDED (2026-11-17, session 169) — THE
      RELOCATION ENGINE, cut two of the static lane: the math
      that makes an archived member's bytes runnable at a placed
      address (backends/native/reloc.rho — pure additive, no
      emission change). FOUR FAMILIES seated, the four the C
      fixtures carry: BRANCH26 (imm26 bits 0-25, the delta's own
      >>2, NO +4), PAGE21 (adrp: immlo bits 29-30, immhi bits
      5-23 NINETEEN bits — the shipped writer's own 524287; a
      17-bit mask truncates past 512MB), PAGEOFF12 (add takes
      the raw lo12; ldr/str scale by the opcode's width bits,
      the 0xFFC003FF seat mask — a 12-at-12 mask leaves the low
      two imm bits riding), UNSIGNED (the absolute width-2^length
      write), each triple-pinned (system assembler forms, the
      shipped writer's patch constants, tool-computed goldens).
      Refusals by name: the ADDEND pair, SUBTRACTOR/TLV/arm64e
      families, the section-ordinal row, symnum past the table,
      THE SEAT-BOUNDS LAW (a relocation's whole patch width must
      land inside the section's content — r_address is the
      object's own claim), and THE RANGE LAW (branch26 ±128MB,
      page21 ±4GB — past the signed edge the mask silently wraps
      into a WRONG instruction; the law's own first catch: the
      battery's pre-law branch golden to a +305MB target carried
      imm26 0x48cd59b, bit 25 set — a word that DECODES as a
      branch ~221MB backward). TWO FLIGHT FINDS healed in the
      landing: THE LINK-LANE NAME LAW (an exported `StaticSym`
      under backends/native shadowed the checker's own StaticSym
      at the driver's field accesses — pub use binds INWARD for
      every importer, so the lane's resolved-symbol seat renames
      to LinkSym; the sibling dylib battery went red on the
      driver's st2.home) and the engine test's six debug marker
      writes struck. WITNESS: battery_macho_static.rho's engine
      test — the assembler's own pre-relocation words, goldens
      near/far/both sign edges, the resolver against the cut-4
      synthetic object, nine named refusals. Self canary
      UNCHANGED (additive). OPEN in D2b: member selection,
      section placement, the prebound GOT — then the linux rows
      (the pending linux box).]
      [D2b CUT 6 LANDED (2026-11-18, session 169) — SELECTION +
      PLACEMENT, cut three of the static lane: WHO rides and
      WHERE (backends/native/link.rho — pure additive). THE PULL
      LAW: a member rides only when the link OWES a symbol it
      defines — the caller's roots plus the pulled members' own
      undefineds, walked FIFO to fixpoint against the ranlib
      table; THE NO-PULL LAW: a name the caller PROVIDES (the
      executable's own seat or a dylib bind) satisfies the debt
      without pulling — ld's own behavior, not a collision; THE
      DUPLICATE LAW: two PULLED members defining one extern
      refuse by name; THE FIRST-ROW LAW: a table listing one
      name under several members answers the pull with its first
      row; THE ISA LAW: an amd64 member refuses before any patch
      rides (its type numbers name other families); an extern
      claiming a section past its own table refuses. THE
      PLACEMENT: members in pull order, sections in object
      order, two independent segment cursors (__TEXT at
      text_base; __DATA and __DATA_CONST share data_base's
      band), each seat 2^align-rounded — THE SEGMENT SEAT covers
      exactly the three families real C objects carry, anything
      else refuses by name; the output IS resolve_syms' own
      sect_bases shape, and placed_syms hands the global
      name→seat map for the callers' undef_addrs. FLIGHT FIND,
      the second naming-law seat in two cuts: THE FIELD-TYPE
      SCOPE LAW — a field access resolves the value's TYPE NAME
      in the consumer's scope, so a module touching another
      module's struct-typed values must import the name itself
      (link.rho's sc.seg on archive's ObjSection failed in every
      minimal graph while the fat battery graph masked it;
      reloc.rho's own `use archive.ObjReloc` was the tell). The
      same root as cut 5's link-lane name law — REGISTERED as a
      module-system row: type references bind at the use site,
      not the definition site. WITNESS: battery_macho_static's
      cut-6 test — the consistent archive (rows name the member
      that truly defines), pull/no-pull/alignment/first-row rows,
      the E2E into the engine (placed seat + resolved extern +
      patched BRANCH26 golden), eight named refusals. Self
      canary UNCHANGED (additive). OPEN in D2b: the prebound
      GOT + the driver's own link seat — then the linux rows.]
      [D2b CUT 7 LANDED (2026-11-18, session 169) — THE
      PREBOUND GOT, cut four of the static lane: a static link
      owns its own address-of band (backends/native — link.rho's
      plan_got + reloc.rho's seated families, pure additive).
      PROBE-PINNED against the host clang (-fPIC, arm64): rtype
      5 = GOT_LOAD_PAGE21 (pcrel, the adrp), rtype 6 =
      GOT_LOAD_PAGEOFF12 (the ldr) — the extern-data pair
      90000008/f9400108 on x8. THE PLAN: one 8-byte slot per
      DISTINCT extern the members' GOT rows reference,
      first-REFERENCE order, the band 8-aligned after the data
      cursor (LinkLayout grew text_end/data_end — the layout's
      own cursors, no-pull keeps the bases); a branch-only
      extern owes no slot. THE LAW: a GOT row patches toward the
      SLOT's address, never the symbol's — the slot's CONTENT
      (the symbol's final seat, an absolute 8-byte write) is the
      image writer's own row; apply_relocs gained the parallel
      per-nlist `got` vec (-1/absent = no slot → refusal by
      name), and the adrp-toward-slot rides the same ±4GB range
      law. plan_got's bounds row guards the pub API against
      hand-built layouts (the archive path cannot reach it — the
      cut-4 reader validates the extern symnum at parse; the
      battery pins it with a hand-built LinkLayout). WITNESS:
      battery_macho_static's cut-7 test — the two-pair GOT
      fixture (a second extern's slot at lo12 8 pins the ldr's
      64-bit scaling: f9400508), the slot map's order, the
      tool-computed goldens, two refusals. Self canary UNCHANGED
      (additive). OPEN in D2b: the driver's own link seat (the
      image writer that consumes layout + plan + patches) —
      then the linux rows.]
      [D2b CUT 8 LANDED (2026-11-18, session 169) — THE IMAGE
      BANDS, cut five of the static lane: the assembler slice —
      link.rho's build_bands turns layout + plan + seats into
      the WRITER'S input (pure additive). Two flat bands: TEXT
      [first placed __TEXT addr, text_end) and DATA [first
      placed __DATA* addr, got base + got size) — every byte
      between written or zero; THE BAND-BASE LAW (the cut's own
      flight find): a member set with NO data section seats the
      data band AT the got base — the band is the slots alone,
      never a phantom gap to the image base (LinkBands carries
      both bases for the writer's own seats). Each placed
      section's bytes slice from its member at the section's
      file offset (a claim past the member refuses — the reader
      bounds the TABLE, never off+size), patch at the final
      seat, write into the band; S_ZEROFILL rides zero, every
      other non-S_REGULAR type refuses by name. The slots' own
      bytes: 8-byte absolute seats from the archive's answer or
      the provided band (a hand-built plan naming an unowned
      symbol refuses — the pub API guard the archive walk can-
      not reach). WITNESS: battery_macho_static's cut-8 test —
      the cut-6 archive E2E (the branch golden rides INSIDE the
      assembled band), the cut-7 GOT archive E2E (the pairs in
      text, the slots' seats in data), three refusals. Self
      canary UNCHANGED (additive). OPEN in D2b: the driver's
      link seat — the Mach-O writer consuming the bands into a
      final executable, the CLI surface, the smoke's live leg —
      then the linux rows.]
      [D2b CUT 9A LANDED (2026-11-18, session 169) — THE STATIC
      MERGE'S WRITER HALF: macho_dylib_w grows the prebound
      parameters (st_text/st_data band bytes + st_seats, the
      per-extern archive answers — every historical call site
      passes empties, the byte-identity law re-pinned by all
      three macho batteries whole). THE PREBOUND SEAT LAW: an
      extern the archive answers NEVER enters the bind stream —
      its GOT slot carries the answer as a link-time constant
      written into the page at emit; the bind rows ride for the
      rest at their TRUE slot offsets (the stream's uleb offsets
      name slots by address). THE BAND SEATS: the text band
      rides a third __TEXT section __stat at align16 past the
      code (le_off clears it — the seat fixpoint threads the
      band lengths); the data band rides the GOT page's tail as
      __sdat, __DATA growing PAGE + align8(band); the __DATA
      page exists for the band alone (no externs needed). FLIGHT
      FIND: THE STUB-PAIR BOUNDS LAW — every stub's 12-byte seat
      rides INSIDE the code (the isel's own contract); a
      synthetic row past the end would patch into whatever rides
      after (the band found it first — two battery fixtures
      carried the benign-for-years off-12 shape, now refused by
      name and healed). The exec-only seat: the dylib road
      refuses the bands by name (its own static lane is a later
      row). WITNESS: battery_macho_static's cut-9 test — the
      parsed image (the section headers, the band bytes at their
      seats, the prebound slot vs the dyld-bound zero, the
      refusal). Self canary UNCHANGED. OPEN: cut 9b — the
      driver's two-run law (place, size, re-place at the final
      bases), the STATIC CLI rows, the live smoke leg.]
      [D2b CUT 9B LANDED (2026-11-18, session 169) — THE
      DRIVER'S LINK SEAT, and the static lane answers E2E:
      `--static=<archive>` — a rho program calls C-compiled
      archive code beside the dyld binds. THE TWO-RUN LAW: run 1
      sizes the bands at a page-multiple base (base-independent
      by the alignment seat law — a section past 2^4 alignment
      refuses at placement), the writer's band-seats helper
      answers the final bases, run 2 places and patches at them.
      THE MISS-FALLBACK LAW: an extern the archive lacks falls
      back to the dyld lane (the retry loop moves the miss into
      provided — ld's lazy-pull semantics; the --dylib rows
      answer first); the stubs' names ride underscored, the
      answers return bare. FLIGHT FINDS: THE __LD DROP LAW (the
      real clang object carries `__LD,__compact_unwind` —
      linker-consumed metadata, placement drops it whole) and
      THE PIE REBASE LAW (prebound slots hold absolute seats;
      PIE slides the image and an unslid slot jumps into the
      void — lldb's slide-zero default masked it, the direct
      exec found it; the fix is the classic rebase stream in
      LC_DYLD_INFO_ONLY before the bind blob, one pointer cell
      per prebound slot + the band's own GOT slots, THE
      DO-OPCODE LAW probe-pinned against ld's own
      -no_fixup_chains bytes: 0x50|count, the IMM form). The
      StaticBands bundle replaces the loose writer params
      (default() is the historical road whole). E2E: the smoke's
      static leg — clang+ar build the archive, rho-self builds
      native130.rho, the RUN answers through the archive's own
      code (stat_twice's intra-archive branch, getpid
      dyld-bound, ASLR live) + both refusals. THE COVERAGE
      REPAYMENT (same session): the S_ZEROFILL row (a zerofill
      section seats its span but reads no content — the battery
      offsets its file claim to 9999 so a stray read would
      refuse), the rebase-stream battery row (the pointer-type
      set, segment 2, the per-cell SET_SEG+uleb+DO encoding
      pinned byte-for-byte — ld's own 0x50|count IMM form, the
      three-byte uleb of 16392 law), and the driver's merge
      IN-BATTERY (a synthetic archive written to build/,
      build_native_mac_st over tests/ir/native130.rho, the
      prebound slots vs the dyld-bound zero, the __stat
      section, the two-cell rebase stream) — the smoke keeps
      the live legs, the battery owns the law rows; batteries
      7/7 + 6/6. OPEN in D2b: multiple --static containers, the
      UNSIGNED rebase row (a member data word an UNSIGNED row
      patches holds an absolute seat — it owes the stream too),
      the linux rows (the pending linux box).]
      [D2c CUT 1 LANDED (2026-11-14, session 161) — THE DYLIB
      ARTIFACT: rho fns compiled into a .dylib as C symbols —
      the --target=native-mac-dylib road (the exports ride the
      existing --export channel; the install name is the output's
      own path, a declared build input). The writer's own law:
      filetype 6, LC_ID_DYLIB in LC_MAIN's place (the load-dylib
      pad fixed to the COMMAND's own byte count, not the
      stream's), the export trie WRITTEN
      (backends/native/exports.rho — trie_build/trie_serialize:
      the flat node table, the depths' widths on a monotone
      fixpoint; THE SORTED LAW ENFORCED IN THE BUILD itself —
      the sibling edges walk in byte order, the names and
      addresses permuting together on the build's own copy, the
      caller's flag-ordered rows untouched), the trie riding the
      linkedit tail at LC_DYLD_INFO_ONLY's export seat, and the
      PARTITIONED symbol table (locals N_SECT then extdefs
      N_SECT|N_EXT, the dysymtab slices what ld counts). ONE
      predicate owns the export-name law at every seat
      (exports.export_matches: exact, or the ".<fn>" module
      suffix) — the macho writer's resolution AND the driver's
      reachability seeding (an fn no caller reaches still ships:
      the exports are a root set beside the entry). The cut's
      boundaries refuse by name, both roads' own law: an
      extern "C" import (or a --dylib row) on the dylib road,
      a non-mac arch, an unknown export, an ambiguous name, and
      the CLI's own no-rows usage error. E2E: a rho module's
      rho_add/rho_scale dlopen'd by a clang-compiled C consumer
      (tests/ir/native117.rho + native117_consumer.c + the
      smoke's leg) — 'dylib ok'; nm reads the table, codesign
      --verify clean. The battery pins the writer against the
      D2b reader (the round-trip: serialize then dylib_row finds
      every name; the one-symbol byte pin) and the header walk
      (filetype 6, the ID_DYLIB install name, the dysymtab
      slices, the 14/15 partition, the sort law's byte-identity,
      the refusals) — battery_macho 35/35. FLIGHT FINDS, healed
      in review before any flight: the dysymtab wrote 19 fields
      under a cmdsize of 80 (every later command 4 bytes stale),
      the trie's export offset passed 0 to the command writer,
      the trie was built from unsorted flag-order rows, and the
      reachability BFS pruned uncalled exports to nothing. OPEN
      in D2c: runtime init/shutdown, the generated header,
      externs INSIDE the dylib, the linux rows.]
      [D2c CUT 2 LANDED (2026-11-15, session 163) — THE RUNTIME
      INITIALIZATION SEAT: the module head IS the initializer on
      the dylib road, run by dyld at load from
      `__TEXT,__init_offsets` (the host toolchain's MODERN
      initializer format — one u32, __TEXT-relative, section type
      0x16, probe-pinned against a clang constructor dylib and
      verified live; the classic __mod_init_func pointer form is
      retired before it was ever written) BEFORE any export can
      resolve. The initializer: the shared mn_window_establish
      emission (the exec stub's own mmap+diag+align sequence,
      factored to its own pub fn in a bytes-neutral pure seam —
      both mac artifacts rebuilt byte-identical at the same
      paths), the base parked in a FORCED __DATA page's slot-0
      cell (zeros in the file, inside the signature's hashed
      band — the writer's datasize/LINKEDIT math rides the page),
      then the pool copy + gcell/walker fills; it restores the
      consumer's x27/x30 pair whole (the AAPCS64 callee-saved
      law) and returns — the library never touches the process's
      signal handlers (the panic handler + the no-panic-across-C
      boundary are D2d's rows; a panic in an export is the trap
      seats' defined death). EVERY EXPORT'S C SYMBOL IS A THUNK —
      24 bytes appended to the module image, 4-aligned (arm64's
      own grid; the first flight appended mid-word and the
      consumer SIGBUS'd ON THE STP): park x27/x30, adrp+ldr the
      cell (a PRE-ZEROED pair the writer patches against the
      final vm seats — the D2b stub law, the markers riding the
      syms channel as dylib_cell_store/dylib_thunk_<fn> rows),
      bl the fn, restore, ret — the consumer's own x27 survives
      the call and any THREAD may enter (per-call reload; the
      single-threaded allocator stays the law until E2-native).
      FLIGHT FINDS, healed in the landing: the ARM BRANCH LAW —
      a bl's target is its OWN pc + imm26*4, no +4 (the x86
      rel32 habit landed every export 4 bytes early: main's
      ret, a silent IDENTITY call — root-caused under lldb with
      the assembler as the referee); the LC_CODE_SIGNATURE
      datasize's page subtraction now guards the dylib road too
      (the first build declared a wrapped negative datasize and
      objdump refused the file whole). SHUTDOWN is the
      process-exit law (the library's heap lives to exit; a
      consumer holding rho values must not dlclose — D2d's
      ownership row). E2E: exports that USE the runtime — a Vec
      build+sum (allocator + walkers), a formatted length (the
      fmt builder + pool), a pool literal — through a
      clang-compiled consumer, codesign clean, the init_offsets
      u32 pinned against __text's own offset in the smoke's new
      mac leg (tests/ir/native118.rho + native118_consumer.c);
      cut 1's add/scale consumer still green THROUGH THE THUNKS.
      battery_macho 36/36 (cut 1's row re-seated on the marker
      contract — the partitioned counts grew; cut 2's row pins
      the section, the cell page, and the EXACT patch words,
      with both internal refusals by name). OPEN in D2c: the
      generated header, externs INSIDE the dylib, the linux
      rows.]
      [D2c CUT 3 LANDED (2026-11-15, session 163's second wind)
      — THE GENERATED HEADER: every dylib build writes
      `<stem>.h` beside the artifact (a declared build output;
      a refused build leaves no orphan — the write seats after
      the writer's success): one C prototype per export, TYPES
      ONLY (IrParam carries no names; a no-arg fn is C's strict
      `(void)` form), the include guard folded from the install
      name (deterministic), and the runtime contract stated in
      the header itself (the initializer runs at load — no init
      call exists; the heap lives to process exit — no dlclose
      under live values; a panic terminates the process). The
      type map is the SCALAR SEAT alone (the numeric lanes →
      stdint, bool → stdbool, f32/f64 → float/double); an export
      whose param or return leaves the class refuses BY NAME
      whole — the honest-contract law (a managed handle has no
      specified C shape in this cut; a wrong-signature header
      would silently miscompile the consumer). E2E: the smoke's
      consumer compiles `-include` the generated header (the C
      compiler type-checks every call against the library's own
      contract) and the non-scalar refusal is pinned by name
      with no orphan header. WITNESSES: the full native smoke
      PASS over the cut-2 tree (every leg, the new mac118 rows
      included); suites 661/661. OPEN in D2c: externs INSIDE the
      dylib, the linux rows (the pending linux box).]
      [D2c CUT 4 LANDED (2026-11-15, session 163's third wind)
      — EXTERNS INSIDE THE DYLIB: cut 1's self-contained boundary
      RETIRED — a library that both imports (extern "C" +
      --dylib rows) and exports. ONE LC_DYLD_INFO_ONLY carries
      the bind stream AND the export trie (the chain: dico →
      bind → trie; the emit walk reordered so the trie lands
      AFTER the bind; the extern-only road's 1-byte empty trie
      seat retired when the real one rides); the LOAD_DYLIB rows
      seat beside LC_ID_DYLIB; the dysymtab's undefined slice is
      real (n_ext after the extdefs); and the runtime-base cell
      moves to __DATA's slot n_ext — the externs' D2b slot law
      untouched, the patched adrp+str/ldr PAIRS carrying the
      slot's lo12 in imm12 (the battery's synthetic rows taught
      the lesson: the patch sites must be DISJOINT pairs, and a
      16-byte demo cannot seat three — the rows ride a padded
      32-byte twin). The --dylib rows resolve ONCE above the
      branch fork (the ffi_stub scan is name-keyed,
      position-independent) serving the dylib road AND the exec
      road's writer seat. FLIGHT FINDS, healed in the landing:
      the ncmds formula double-counted the merged dyld-info (the
      walk ended past sizeofcmds — dyld's "malformed load command
      17 of 17" named it), and the extern-free dylib wrote
      bind_size 1 (the empty stream's terminator byte — dyld
      parsed a bind at file 0, "malformed uleb128"; the honest
      zero pair rides when no externs do). E2E: native119 — an
      export answering through BOTH imports (a clang-compiled
      helper dylib pulled in transitively at dlopen +
      libSystem's getpid guard), the generated header seating
      the consumer, codesign clean, otool -L naming the helper
      row. battery_macho 37/37 (the cut-4 row pins the ONE
      command, the bind→trie chain, the cell-slot patch words;
      cut 1's row re-pinned on the retired refusal). The exec,
      extern-exec, and pure-dylib roads rebuild byte-identical;
      suites 661/661. OPEN in D2c: the linux rows (the pending
      linux box).]

## Wave E — the native close (boot untouched by design; the wasm road is the oracle)

- [ ] **E1 (0.4.0) — THE native91 REMAINDER**: time.now /
      rand.seed_from_os / wasi fd_stat·fd_size·poll_read /
      fs metadata·rename·remove·seek·tell / read_dir on BOTH
      linux roads — every cell the reach map refuses today,
      following the argv/environ/read_dir pattern the 0.3.x cuts
      already proved (native105/106/113/114 and their gate
      legs). Acceptance: each seat's E2E fixture + leg; the
      reach map cell flips in the same commit.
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
      [THE WASM TOMBSTONE PORT LANDED (2026-11-16, session 167's
      second wind — the row above's own cut, closed same day):
      the seal rides BOTH wasm kernels whole (boot's kernel.c
      and the self road's kernel_core.rho — one law, two
      emitters). THE SEATS: the wasm road owns no standalone
      k.free — the ladder's push rides k.release's shared death
      tail (and the atomic twin's under the threads profile) —
      so the stamp lands THERE, in the walker seat [p+8] (the
      dispatch already ran above it), and k.wrelease's LINGER
      PATH owns its own push and its own seal (the weak_pinning
      catch — the first flight missed it and the linger
      recycle refused whole). THE POP: k.alloc verifies the
      seal (and only the seal — the span law already reads the
      size word at the push) and on a forged entry advances the
      head through THE RANGE GUARD (the link must be 0 or a
      block inside [pool_top, end) — the wasm link rides the RC
      SEAT [p+0], so a dangling retain/release BENDS THE LINK
      and the guard is the healing side) and falls to the bump
      lane — the one-shot advance, this road's own shape (the
      mac lane's bounded retry loop stays the mac lane's). THE
      DISPATCH BOUND: the vt read in the death tail now gates
      on vt != 0 AND vt <u pool_top — the records live below
      the pool top, the tombstone folds into the skip lane with
      every wrapped offset. THE CANARY re-minted with the
      kernels (every wasm output shifts — the fresh digest
      rides tests/canary/seed.sha256, read it there). WITNESSES:
      boot kerneltest's
      tombstone_forged_entry (the behavior row — a foreign word
      over the seal, the alloc refuses, the head heals, the
      fresh block counts clean) and the kernel battery's
      white-box pin (the seal const in all three seats, the
      validation compare adjacent); selftest 2345 whole.]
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
      161's tail): the 50ms law generalized from the join
      protocol to the user seat — `a.wait`'s timeout operand is
      50000000 on BOTH roads (lowintr's futex arm, boot's
      emit_atomic_futex twin), and the bool fold corrected with
      it: the old eqz mapped the wasm status 2 (timed-out) to
      FALSE — a bounded wait would have lied "the value differed
      at entry"; the fold is ne 1 now, so false is the entry
      mismatch ALONE and a timeout returns as a wake (spec §27-2
      amended; the std wrappers drop the result whole, so they
      ride unchanged). Pinned by
      tests/threads/futex_timeout_test.rho (the no-notify wait
      returns true within the bound; the mismatch half rides
      futex_seat_test); the spawn leg carries it, both roads.
      "Never a hang" is TRUE again at every seat — the round-two
      repayment's honest wording superseded the same day.]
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
