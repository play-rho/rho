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
      [REVISED BY D1's docs-first cut, 2026-11-11: type-system.md
      §32.5 re-scopes the asset — every call_indirect is kernel
      dispatch OR a dyn vtable call; the white-box row re-pins
      with the dyn lane when D1's emit lands (the row's own
      acceptance, unchanged otherwise).]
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
- [x] **N1.0/N1.x (0.3.0)** the native backends became a scheduled
      release — LANDED: the tag **v0.3.0** cut 2026-10-28
      (98c2982, in master's history), riding the close-out arc
      (the review chain, the perf ladder, the ring's parked-child
      CI form) recorded in the Phase N file. — see Phase N above.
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
      the 0.2.3 gparams wave), A2 — **DOCS-FIRST SETTLED
      (2026-11-09, session 139m): `type-system.md` §30** carries
      the law whole (seats declared `type Item;`, no defaults, no
      bounds in 0.4.0; impls pin exactly once; the projection
      `T.Item` is symbolic inside generic bodies and resolves at
      the instantiation — the clone mint substitutes pins, the
      dump carries no projection syntax, the boot byte law holds;
      the Iterator re-shape is the register's breaking row,
      std-first with a named old-arity diagnostic). Slices: (2a)
      the seat/pin syntax through both parsers (no checker
      consult, refusal-free parse) — **LANDED 2026-11-10
      (session 140): `type` keyword + `ND_TYPE_SEAT`/`TypeSeat`
      node, trait member seats + impl pins parse whole, fmt
      re-renders both rows, dump renders the seat/pin rows
      identically on both roads, and every checker/emit walker
      that treats a member as a fn skips the seat (the inertness
      promise: a pathological `type drop = …;` pin can never pose
      as the death method); the check-cache interface
      fingerprint stays seat-blind in 2a by construction (seats
      are observable to nothing — 2b grows the fingerprint when
      pins begin to refuse)**; (2b) the trait tables + pin
      checking (unpinned/doubly-pinned/unresolved-name refusals)
      — **LANDED 2026-11-10 (session 140): six identical
      refusals on both roads (unknown-seat pin, doubly-pinned,
      unpinned, unresolved-name-in-pin naming the seat, seat/
      method collision, seat declared twice), the pin's right
      side walking as a full annotation under the impl's own
      generics with Self legal; the check-cache interface
      fingerprint grows seat rows (pub traits) and pin rows
      (name + pinned type) — a trait gaining a seat or an impl's
      pin changing re-keys dependents, so the refusals hold on a
      warm cache; the self impl-decl walk now skips pins at the
      fn-check, graft, and receiver-stamp passes (a pin never
      rides the Self-subst or the cache rows)**; (2c) the
      projection type + its symbolic Eq + the clone-mint
      substitution at instantiation — **2c-1 LANDED 2026-11-10
      (session 140): `T.Item` parses in type position on both
      roads (two plain identifiers joined by one dot — the type
      grammar had no dotted form, so the shape is unambiguous),
      validates against the BASE's bounds (the base must be a
      gparam of the enclosing declaration and some bound must
      declare the seat — two named refusals), renders by its
      spelling in diagnostics and fmt, same()/ty_eq compare a
      projection only to itself, and the three Ty byte codecs
      (lay_ser, irser_codec, ckcache) refuse a Proj loudly
      (§30.4's 'never serializes' law — a checker defect cannot
      corrupt a byte stream silently); the self fn walk now seats
      the fn's OWN gparams in cur_gps BEFORE the signature
      validates (the old after-order was masked — tvars
      gparamized to Var and skipped validation whole); the
      abstract generic body carries projections symbolic and
      uninstantiated — 2c-2 is the mint**. 2c-2 LANDED 2026-11-10
      (session 140): the mint resolves — boot's ck_subst_ty gained
      the TY_PROJ arm (a tvar binding REBUILDS the projection
      under the fresh base — the unify dance's renames ride whole;
      only a concrete base resolves, through the trait decl
      stamped on the node at the annotation walk, to the
      satisfying impl's pin, a generic impl's pin binding its own
      targs positionally from the base's args; unresolvable
      concretes poison with Err — the bounds law already refused
      at the call); self gained proj_resolve (the impl-table
      consult, threaded through build_ginst_clone, clone_mono_node
      — now carrying (ck, gps) — the default-member clone, and
      both call lanes' want/ret seams), the Proj base moved onto a
      one-element Ty payload (the substitution walks rewrite it
      whole), and ty_gparamize/ty_gparamize_fresh rewrite the
      base with the rest (the fresh-name dance never strands an
      original spelling inside a projection). Both pin shapes fly
      on both roads (concrete Item=i32; generic Item=K bound
      positionally), the clone's body checks at the pinned type,
      and the dump carries no projection syntax;
      (2c) the projection type + its symbolic Eq + the clone-mint
      substitution at instantiation; (2d) the Iterator re-shape +
      std/prelude migration + the named diagnostic — **LANDED
      2026-11-10 (session 140): the prelude's Iterator carries
      the seat (`trait Iterator { type Item, fn next(mut self) ->
      Option[Item], }`, all three embedded copies re-shaped), a
      BARE seat identifier inside the trait's own members is the
      projection Self.Item (the member's signature sees the
      satisfying impl's pin; the rewrite lands on the node, the
      tables share it), the shape compare resolves the
      Self-projection at the impl's target (boot's tsubs grows a
      Self entry for SEATED traits only — the seatless operator
      family keeps its raw-Self flow), and for-in over a BOUNDED
      GENERIC fires the protocol desugar by the bound (the loop
      variable rides the symbolic projection in the abstract
      body; the clone's re-check types it at the pin). The old
      arity refuses with the NAMED diagnostic — 'the element of
      Iterator is the associated seat Item (0.4.0)' — quoting the
      spelling, identically on both roads; the §28.2 fixtures
      re-pinned in the same cut (Countdown + the generic Wrap[T]
      impl with `type Item = T`), std carries no Iterator impls of
      its own (grep-verified — the migration is prelude +
      fixtures whole)**; (2e) the battery/suite rows (round-trip,
      dump parity, the §28.2
      fixtures re-pinned) — **LANDED 2026-11-10 (session 140):
      battery_front's own row pins the whole surface — the AST
      dump's byte format over the seat/pin/projection rows (the
      dump-parity law's row: 'type Item', 'type Item = i32', and
      the projection's spelling in the generic signature), the
      fmt round-trip fixpoint over the canonical seat text, and
      the mint through check_src (both pin shapes, concrete and
      generic, resolving at the instantiation). ITEM (2)
      ASSOCIATED TYPES LANDED WHOLE — slices 2a–2e, seven
      commits, both compilers at every seat**;
      fixtures re-pinned); (3) `#[repr(C)]` by-value
      aggregates — needs #1 plus a D30/D34 opening (pointers-only
      today), A2 + D34 revision — **DOCS-FIRST SETTLED
      (2026-11-10, session 140): `type-system.md` §31** carries
      the law whole and the D30/D34 revision is recorded (the
      attribute seat is exactly 'repr(C)' on struct declarations,
      the field law is the scalar whitelist plus C-shaped enums
      and fixed rows, managed fields refuse — a value copy has no
      reference to borrow, the boundary copy is the payload alone
      at natural C alignment with the sret crossing by the
      platform rule, and the ownership law bars Drop on a value
      copy while Eq/Hash/Show ride the ordinary impls); the 0.2.x
      move-on recommendation is overtaken — 0.3.0 shipped, the
      row rides 0.4.0 as scheduled, W.ffi-native consumes the
      table. Slices: (3a) the attribute grammar + the field law
      + the layout pin — **LANDED 2026-11-10 (session 141):
      `#[` lexes as ONE two-byte token (T_ATTR/TokKind.Attr, '#'
      alone keeps the stray-character refusal), the attribute
      parse seats exactly `repr` `(` `C` `)` `]` at the decl head
      with every miss refusing by the surface law ("the attribute
      seat carries 'repr(C)' alone in 0.4.0", one attribute per
      decl) and the attach law ("the attribute attaches to struct
      declarations alone in 0.4.0", every non-struct head alike),
      Node carries repr_c and the struct's SPAN OPENS AT THE `#[`
      (the extent law — adding the attribute re-keys every digest
      that folds the declaration); the FIELD LAW fires at the
      struct's annotation close on both roads with the spec's own
      message whole (the managed class named in the tail: string
      the spec's quoted example, slices, struct refs, payload
      enums, tuples, fn, v128, gparams, rows of managed elements);
      the OWNERSHIP LAW's Drop impl refuses at the declaration;
      and THE LAYOUT PIN — one CLayout/CLay row per checked
      repr(C) struct on the checker's own table (declaration order
      at natural alignment, no rho_obj header, tail-padded; a
      generic decl rows nothing — the crossing is 3b's), pinned by
      battery_front's white-box row on the self road and the
      checktest row on boot (the same declaration, the same
      offsets: P [0,8,16,18] size 24 align 8, Q [0,4] 8/4); the
      check-cache interface digest grows the reprc seat for pub
      structs (the 2b precedent — a stale record never swallows
      the refusals), and check_src/check_src_set's hand-driven
      walk seats the law too (the batteries' harness reads the
      table). Witnesses: selftest 2309/0 (the lex rows + the
      layout pin), suite 541/541 (the lang fixture + twelve diag
      rows, both roads), battery_front 56/56 + stmt 50/50 +
      ckcache 17/17, the canary BYTE-IDENTICAL (the attribute
      moves zero existing bytes), dump-parity byte-identical over
      the repr(C) fixture, fmt fixpoint (the attribute renders on
      its own line, the round-trip re-parses), INC_VTAG re-keyed
      (the parse surface moved)**; (3b) the FFI lanes (signature
      whitelist, sret both directions, the emitted header's
      typedef) — **LANDED 2026-11-10 (session 141): the SIGNATURE
      WHITELIST grows the by-value class on both roads (a
      #[repr(C)] struct in a two-segment extern's seats is the
      payload copy; the generic crossing refuses — "the repr(C)
      crossing is concrete (0.4.0)" — and the CALL seat refuses
      loudly by name until W.ffi-native's dlopen row lands: the
      signature is law, the machinery is the next row, never a
      reference passed where C expects bytes); the CLay/CLayout
      rows grow the CROSSING SEATS — the per-field C declarator
      rows (name/off/cty/row_n; the C-type table _Bool, the
      stdint widths, size_t, float/double, the enum's own name),
      the C-enum typedefs (first-use order, deduped), and the
      SRET classification (the platform rule: >16 bytes, two
      eightbytes, passes by hidden pointer both directions); and
      the EMITTED HEADER grows the typedefs beside rho_obj —
      `rho build --emit-header` appends the block from the
      checker's own table (deterministic check order, offsets
      and sizes in the comments, the sret mark, the enum
      typedefs; the include guard closes AFTER it — the
      header/tail split keeps the no-repr(C) form byte-identical
      to the pre-3b string). Witnesses: selftest 2321/0 (the
      layout pin grown: cty rows, the enum decl, both sret
      classes, the header text end to end), suite 543/543 (the
      lang fixture's extern seats + two new diag rows: the call
      refusal, the generic crossing), battery_front 56/56 (the
      white-box pins: uint8_t/int64_t/int8_t[3], "typedef enum
      { A, B } E;", P sret / Q not), ckcache 17/17, the canary
      BYTE-IDENTICAL, dump-parity over the fixture, fmt fixpoint,
      INC_VTAG re-keyed (10370742243997319022)**; (3c) the
      battery/native differential rows — **LANDED 2026-11-10
      (session 141): THE INERTNESS PAIR, at the artifact level —
      the same program with and without #[repr(C)] on its structs,
      written to ONE path twice (the first cut compared two
      differently-named files and the embedded source-path symbol
      strings moved four bytes — the finding that named the
      harness), builds to BYTE-IDENTICAL artifacts on every lane:
      the wasm road and all three native roads (amd64/linux,
      arm64/linux, arm64/mac) — §31.3's own law (the attribute
      pins the boundary shape; the in-rho layout, the walkers,
      and every emitted byte stand unchanged), proven at the
      artifact level in battery_macho's own driver-threading
      family. The FFI crossing's own differential (real dlopen
      seats, sret both directions) rides W.ffi-native's row —
      this slice pins the floor it lands on. Witnesses: the row
      green under the raised fuel, the fnv/last-page neighbors
      green, selftest 2321/0, suite 543/543, canary
      byte-identical, fmt fixpoint, INC_VTAG re-keyed
      (10129704096597790617)**;
      (5a) `std.regex` — **LANDED 2026-11-10 (session 141,
      0.4.0 item 5's first package): a Thompson-NFA regex engine
      whole — patterns compile through a named-refusal parser
      (the catalog: unclosed '(' / '[' , unbalanced ')', the
      empty class, the trailing backslash, nothing-to-repeat,
      m<=n, non-numeric bounds, the '}' miss, double quantifiers,
      the bad escape, the empty '|' arm, the 1000-bound and
      65536-instruction caps) into a split/jmp program over
      byte-literal/any/class instructions, classes as 32-byte
      bitmaps with the ASCII shorthands (\d \w \s and their
      negations, merges inside [...] legal), anchors resolved in
      the epsilon closure with the position context, and the
      bounded repeats as textual re-expansion. Matching is a
      generation-stamped thread-list simulation — LINEAR in the
      input per start, no backtracking, no catastrophic cases;
      find() answers LEFTMOST-LONGEST (the POSIX-lite law, pinned
      by the a|ab row); the semantics law (byte strings, '.'
      excluding '\n', '^'/'$' at the ends alone) is the module
      header and the test matrix both. THE ENGINEERING LESSONS
      the matrix probe caught, all in the compiler's own shape:
      the quantifier scaffolding OWNS the atom's seat (a stray
      leading copy turns '*' into '+'), the alternation's head
      split must be the fragment's ENTRY (arm2 is unreachable
      when arm1's first byte fails otherwise), and the anchors
      ride the closure, never the step. The surface:
      compile/is_match/find over a package-private Regex (§29's
      constructor law), Match { pub start, pub end }. Witnesses:
      suite 549/549 (the 40-case matrix, both roads), selftest
      2321/0, the canary byte-identical, fmt fixpoint, INC_VTAG
      re-keyed (7995414439678675798, 188 files)**. THE
      COMPLEXITY CUT landed in the same window: find() now runs
      the SINGLE-PASS UNANCHORED simulation — one thread list,
      each step seeding the next start's thread (the earlier
      births ride ahead, the pc-mark keeps the earlier birth at
      a shared pc — the leftmost law by construction), seeding
      stopping at the first recorded match — O(n*m) against the
      per-start retry loop's O(n^2*m); measured, the 20K-byte
      no-match worst case runs in 1.06s interpreted (the retry
      loop's ~4e8 steps die at any cap), the whole 40-case
      matrix byte-stable, suite 549/549 both roads, INC_VTAG
      re-keyed (5532794122169762527). THE CAPTURE SURFACE landed
      in the same window: EVERY group captures ('(' has no
      non-capturing form in this cut), ISave slot pairs ride the
      thread fork (the copy-on-write seat — only a save copies
      the row), find_groups() answers row 0 (the whole match) +
      one row per group (None for the unparticipated seat), and a
      group under a quantifier answers its LAST iteration's span
      (the winning thread's own saves — POSIX-like, the natural
      law once the re-parse re-base seats the slots: the
      quantifier's textual re-expansion re-emits the SAME slot
      pair, the dup_ng_base seat holding the group count at the
      ATOM'S ENTRY so inner atoms never shift the numbering — the
      probe's own find: a shifted count crashed the sim on
      out-of-range saves). Five capture rows pin the law (nested
      groups, alternation under '+', the optional group's None).
      Suite 549/549 both roads, selftest 2321/0, canary
      byte-identical, fmt fixpoint, INC_VTAG re-keyed
      (2781598881959185103). THE ITERATION SURFACE closed the
      package: find_all (the non-overlapping walk, an empty hit
      advancing one byte — 'a*' over "baa" answers [0,0), [1,3),
      [3,3)) and replace_all (the same advance law, every span
      swapped); the flight's own find was the SLICE-RELATIVE end
      — the cursor advanced by the hit's relative end and walked
      backwards into the loop (the fix names the absolute law at
      both seats). Suite 549/549 both roads (57-case fixture),
      selftest 2321/0, canary byte-identical, loop_audit clean,
      fmt fixpoint, INC_VTAG re-keyed (3062815858062554669);
      then (5b)
      std.net and (5c) std.term ride their own windows;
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
      Every in-window item landed through the W.0.4 register —
      associated types (2a–2e), `#[repr(C)]` by-value
      aggregates (§31), `dyn`/trait objects (the register's
      D1), `std.regex` (the package whole);
      `std.net`/`std.term` stay re-pointed at their own later
      windows per the register's deferrability rule; the
      register's own closing cell rides G6's release cut —
      HELD 2026-11-23 on the ring child's fuel-ceiling death
      (the W.0.4 map row's record; the ring relaunches with
      the fuel heal and the release lands on its park).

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
  **THE PROFILE ROW LANDED GREEN 2026-11-23** (session 187, the
  ring-relaunch window — docs-only, the flight freeze obeyed):
  [`../design/ulc.md`](../design/ulc.md) answers all five
  questions on measured numbers (host cost classes via
  `tools/ulc_probe_c.sh`: a cooperative switch parking the
  complete AAPCS64 set is 6.6ns — call-class, ~1/15 the cheapest
  syscall, ~1/1850 of a thread birth+death; the shipped mac
  seats end-to-end: spawn+join ~94µs); the scheduler is DECIDED
  cooperative, deterministic, single-runner-per-thread with
  thread-affine tasks — work-stealing rejected by the profile's
  own table (determinism is the mission; multicore already rides
  OS threads; the revisit condition registered); the RC table's
  honest answer: a switch is NOT a release point, a task DEATH
  is; the native fuel answer is yield-points-only (no preemption
  claim, `RHO_TASK_FUEL` a test seat in testrun's precedent
  shape); the compile lanes stay fork, lawed; wasm-threads
  refuses ulc by name (the interlock's shape). THE PROFILE'S
  THREE SEAT FINDS, registered here (the profiling itself
  surfaced them; all fixes are libs/ rows for the post-park
  window, Find A first — every ulc parking seat rides a working
  wake):
  **ulc.find-a (P1)** — rt_arm64_mac_sync's `k.futex_wake` emits
  op word `0x102` (`UL_UNFAIR_LOCK`'s queue) while
  `k.futex_wait` parks waiters in `UL_COMPARE_AND_WAIT`'s: THE
  WAKE NEVER DELIVERS on the mac lane — every blocked §27-2
  wait cycle pays the full 50ms bound (correctness intact: the
  bound folds a timeout to true, the ABA loops retry, the
  fixtures synchronize through join; the linux lanes' real
  futex(2) WAIT/WAKE pair has no such class). Pinned twice —
  the rho probe's ~50ms handoff and the host raw-svc experiment
  (probe legs `wake102_ms 3001.0` lost vs `wake101_ms 101.8`
  delivered). The fix is ONE IMMEDIATE, line-pinned:
  rt_arm64_mac_sync.rho:243 `mn_movz(mut a, 0, 258);` → `257`
  (both ELF roads use the matching FUTEX_WAKE_PRIVATE(129) —
  no sibling of this defect); it lands with a rho
  handoff-latency row (red today by measurement — no
  known-failure markers, so the fixture rides the fix's own
  commit).
  **ulc.find-b** — the mac spawn table is 64 births per process
  LIFETIME (the slot claims monotonically, join never frees;
  §27-7's "65th spawn" implemented lifetime, not concurrent):
  sequential spawn/join loops die at the 65th birth — the
  defined panic, hit by the probe mid-loop. THE SETTLED LAW IS
  NOT NEW: spawn_slots_test's own comment records "the counter
  never recycles, the settled protocol's own law — a recycling
  redesign is a recorded reconsideration item, not a defect";
  this row's addition is the EMPIRICAL confirmation (the probe
  hit the 65th-birth panic mid-loop) and the two missing pins:
  the OVER-limit path itself (the fixture pins 60-within; the
  65th birth's panic text is unpinned) and the many-thread
  concurrent fan-out shape (no fixture runs >3 threads live).
  The recycle row (clear-at-join + generation bits) rides the
  same post-park window as the recorded reconsideration item;
  the ulc handle law adopts recycling by design.
  **ulc.find-c** — `std.time` refuses on the mac native road
  (E1's raw-svc wall: the clock anchor is linux-only today);
  the ulc window's prerequisite (the scheduler tick, latency
  rows) — the mac clock seat is its own registered row.
  The ulc CODE rows (three switch seats, the runner, the std
  surface with the ulc-aware channel, the finds' fixes) open at
  the post-0.4.0 window, in that order.

  **THE COVERAGE AUDIT (session 187, same window)**: the
  threads/sync fixture family audited whole (11 fixtures) plus
  a sampling sweep of the suite's discipline (diag 317 refusal
  rows via `// expect:`; runtime panics via `// exit: 101` +
  `// err: panic:` — text_span_panic's form; std/time's
  leap/parse/negative edges cross-checked against Python;
  std/native housed in tests/ir's 177 native fixtures; std/sync
  housed in tests/threads by convention). The verdict: the
  suite is dense and disciplined; the ONE systemic hole is the
  class find-a exposed — **no row discriminates a delivered
  wake from a timeout fold** (latency-shaped pins are absent
  from the concurrency family entirely), which is exactly why
  a P1 sat green through every gate. The registered pins:
  find-a's handoff-latency row (rides the fix's commit — red
  today by measurement, never a known-failure marker), find-b's
  over-limit row (pinnable GREEN today via the exit-101+err
  convention: the 65th sequential birth's panic text) and
  >3-live-thread fan-out row; all three are tests/ additions
  that move the superdiff count — they ride the same post-park
  window as the fixes, registered here so the landing session
  finds them.
  **THE MATRIX TOOL (session 188, same window)**: the audit's
  hand-derived label-vs-heading matrix is now `tools/spec_cov.py`
  (+ `tools/spec_cov_expected.txt`, the registered residual with
  every row's channel annotated, + `tools/spec_cov_test.sh`, 9
  rows green): spec sections vs file-prefixed `// spec:` labels,
  the uncovered set, and the DANGLING set (citations of sections
  that do not exist) — `--expect` exits 1 on drift, the shape the
  gate-leg wiring consumes when the post-release window arms it
  (per the audit's own registration the gate itself is untouched
  mid-hold). The tool's first run surfaced what the hand pass
  could not see whole: 18 dangling section references across 64
  fixtures — the inference ladder's `type-system §2.2` (22
  fixtures, the heading never landed), associated types' §30.x +
  `#[repr(C)]`'s §31.x (34 fixtures citing paragraph numbers),
  the spec↔type-system file confusions, and the `§type-system
  90` typo order — plus three uncovered rows the channels did
  not name (§32.4/§32.5/§32.6 carry no label at all). All
  registered in the expectation file, none healed: spec/ and
  tests/ stay byte-stable through the release hold, and the
  post-park fixture-label pass owns every re-point together with
  the spec-heading decision (gain the subheadings or re-point
  the labels).
  **THE SURFACE RFC (session 188, same window)**:
  [`../design/ulc-surface.md`](../design/ulc-surface.md) settles
  what the profile's sketch left open, docs-first per the row's
  own law — `Task[T]` with results plumbed through the join (the
  +1-move carrier law, generation-bit handle recycling, the
  stale/double join a named panic); panic-in-a-task surfaced AT
  THE JOIN (printed at the death, `task: joined a panicked task`
  at the ask — no catch exists, no hang is added); the per-task
  stack law extending the panic catalog's own defined
  stack-overflow (one limit word in the context block, published
  to the thread window at switch — no new register convention);
  the runner's structured exit (main's return joins live tasks
  in spawn order — no daemon class, no stranded task); the
  refusal matrix by call-graph reach from the marked task body
  (the §27-2 seats + thread_spawn/thread_join, the interlock's
  shape); the lock-free single-runner seats (`Mailbox[T]` plain
  words + the all-parked defined panic, `sleep_ns` on Find C's
  clock, the timer wheel); the symbol-space §9 rows (task/Task/
  Mailbox + methods, no keyword burned, one never-list row:
  preemptive scheduling is never); §27-9's determinism wording
  (yield-point interleaving is a pure function of the spawn and
  yield history — canary-eligible without the concurrent
  marker); and the cut order, the checker's reach-walk row added
  between the surface and the Mailbox. Every claim
  cross-checked against the standing law before landing (the
  panic catalog's stack text, §27-2's citation, the never-list's
  freedom, Channel's send/recv/close signatures).
  **THE SECOND COVERAGE LEG (session 188, same window)**: the
  std families the first leg did not reach audited whole —
  regex/json/utf8. Verdict: dense and disciplined (regex's
  16-refusal compile catalog, the leftmost-longest and capture
  and iteration laws, byte semantics; json's surrogate pairs
  AND every unpaired shape, the 2^53 precision edge, -0.0, the
  four malformed parses; utf8's U+FFFD replacement law and the
  4-byte boundary — `is_match` verified exercised inside the
  nomatch helper, a gap the audit first mis-called and
  re-verified before registering). The residual, verified
  uncovered suite-wide, all fixture additions riding the
  post-park window (they move the superdiff count): (1) regex
  has NO pathological-scale row — the O(n·m) single-pass claim
  is unpinned under stress (a long subject under an
  alternation-nest pattern, the robust family's own form; the
  props rounds cover sort/bs/stack/insdel/parse/utf8 but no
  regex round); (2) the EMPTY pattern `compile("")` and an
  embedded NUL byte in the subject — byte-semantics edges the
  catalog does not reach; (3) json's number-overflow shape
  (a 1e309-class literal — the f64-inf answer, refusal or
  defined encoding, is unpinned) and the deep-nesting depth
  (the parser's recursion answer at the stack law's own edge).
  **THE MODERNIZATION BACKLOG CENSUS (session 188, same
  window — the refactor-priority question answered by
  measurement, read-only through the freeze)**: wave A's
  if-let/while-let/let-else/init-shorthand landed AFTER most
  of std/ and the self compiler were written, and the tree
  still carries the old forms at scale — **694 strict two-arm
  `match` sites whose `Option.None => {}` arm is empty**
  (of 825 raw empty-None arms; the count is the
  payload-aware arm scan over std/ + libs/, sample-verified
  by eye at syms.rho:514 and collections/lib.rho:1132), **55
  empty `Result.Err` arms** (each carries a message —
  per-site judgment, the let-else candidate class), and **25
  init-shorthand sites** (`FuncType { params: params, ... }`
  at std/wasm/lib.rho:273-285 the textbook cluster). The
  rewrite rides the modernization wave's own consent
  protocol — a pattern rewrite PROPOSES, `loop_audit.py` and
  the batteries CONSENT (`tools/modernize_loops.py`'s
  standing rule, learned when the wave's first batch hung a
  real battery) — as a registered post-park window row: the
  mechanical if-let conversion first (one converter tool +
  its census test, the for-in wave's own shape), the Err and
  shorthand tails by hand. No edit lands inside the freeze;
  the census numbers are the landing session's baseline.
